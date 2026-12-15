/**
 * OUREL ADS — Testimonial Images Tests
 * Client photo/company logo on testimonial cards, admin-managed,
 * rendered on both the homepage carousel and the testimonials page.
 */
const request = require('supertest');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { initDatabase, seedDatabase } = require('../server/database/init');
const publicRoutes = require('../server/routes/public');
const authRoutes = require('../server/routes/auth');
const adminRoutes = require('../server/routes/admin');
const { authMiddleware } = require('../server/middleware/auth');
const Database = require('better-sqlite3');

function createTestApp() {
  const db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  initDatabase(db, { allowContactIdempotencySchema: true });
  seedDatabase(db);

  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use((req, res, next) => {
    req.csrfToken = () => 'test-csrf-token';
    res.locals.csrfToken = 'test-csrf-token';
    next();
  });

  app.use('/api', publicRoutes(db));
  app.use('/api/auth', authRoutes(db));
  app.use('/api/admin', authMiddleware, adminRoutes(db));

  return { app, db };
}

describe('Testimonial client images', () => {
  let app, db, adminToken;

  beforeAll(async () => {
    const testApp = createTestApp();
    app = testApp.app;
    db = testApp.db;
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' });
    adminToken = loginRes.body.token;
  });

  afterAll(() => {
    db.close();
  });

  test('testimonials table has photo and company_logo columns', () => {
    const cols = db.prepare('PRAGMA table_info(testimonials)').all().map(c => c.name);
    expect(cols).toContain('photo');
    expect(cols).toContain('company_logo');
  });

  test('public API auto-fills company logo from matching client', async () => {
    const res = await request(app).get('/api/testimonials');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);

    const infinix = res.body.find(t => t.company === 'Infinix');
    expect(infinix).toBeDefined();
    expect(infinix.image).toBeTruthy();
    expect(infinix.image).toContain('infinix');
    expect(infinix.avatar).toBe(infinix.image);
    expect(infinix.company_logo).toBeTruthy();
    expect(infinix.company_logo).toContain('infinix');
  });

  test('admin can set client photo + company logo + rating; public API reflects them', async () => {
    const listRes = await request(app)
      .get('/api/admin/testimonials')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    const target = listRes.body.data.find(t => t.company === 'Seekho' && t.client_name === 'Amit Desai') || listRes.body.data[0];
    expect(target).toBeDefined();

    const updateRes = await request(app)
      .put(`/api/admin/testimonials/${target.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ photo: '/uploads/client-person.webp', company_logo: '/uploads/client-logo.webp', rating: 4 });
    expect(updateRes.status).toBe(200);

    const publicRes = await request(app).get('/api/testimonials');
    const updated = publicRes.body.find(t => t.id === target.id);
    expect(updated.photo).toBe('/uploads/client-person.webp');
    expect(updated.image).toBe('/uploads/client-person.webp');
    expect(updated.company_logo).toBe('/uploads/client-logo.webp');
    expect(updated.rating).toBe(4);
  });

  test('admin create accepts image/logo aliases and defaults rating to 5', async () => {
    const createRes = await request(app)
      .post('/api/admin/testimonials')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        company: 'AliasBrandCo',
        client_name: 'Alias Person',
        designation: 'CEO',
        testimonial: 'Great work, highly recommended.',
        image: '/uploads/alias-person.jpg',
        logo: '/uploads/alias-logo.jpg',
        status: 'published',
      });
    expect(createRes.status).toBe(201);

    const publicRes = await request(app).get('/api/testimonials');
    const created = publicRes.body.find(t => t.company === 'AliasBrandCo');
    expect(created).toBeDefined();
    expect(created.photo).toBe('/uploads/alias-person.jpg');
    expect(created.company_logo).toBe('/uploads/alias-logo.jpg');
    expect(created.rating).toBe(5);

    const delRes = await request(app)
      .delete(`/api/admin/testimonials/${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(200);
  });

  test('featured testimonials sort first; drafts stay hidden', async () => {
    const createRes = await request(app)
      .post('/api/admin/testimonials')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        company: 'FeaturedCo',
        client_name: 'Featured Person',
        testimonial: 'Featured quote.',
        photo: '/uploads/featured-person.webp',
        is_featured: 1,
        status: 'published',
        sort_order: 99,
      });
    expect(createRes.status).toBe(201);

    const publicRes = await request(app).get('/api/testimonials');
    expect(publicRes.body[0].company).toBe('FeaturedCo');

    const draftRes = await request(app)
      .post('/api/admin/testimonials')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ company: 'DraftCo', client_name: 'Draft Person', testimonial: 'Hidden quote.', status: 'draft' });
    expect(draftRes.status).toBe(201);
    const afterDraft = await request(app).get('/api/testimonials');
    expect(afterDraft.body.some(t => t.company === 'DraftCo')).toBe(false);

    await request(app)
      .delete(`/api/admin/testimonials/${createRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    await request(app)
      .delete(`/api/admin/testimonials/${draftRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
  });

  test('homepage and testimonials page wiring is present', () => {
    const root = path.join(__dirname, '..');
    const mainJs = fs.readFileSync(path.join(root, 'public', 'main.js'), 'utf8');
    const testiHtml = fs.readFileSync(path.join(root, 'public', 'testimonials.html'), 'utf8');
    const homeHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
    const adminJs = fs.readFileSync(path.join(root, 'admin', 'js', 'admin.js'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8');

    // Shared renderer drives both pages
    expect(mainJs).toContain('testimonialCardInnerHtml');
    expect(mainJs).toContain('testimonials-grid');
    expect(mainJs).toContain('testi-avatar-img');
    expect(mainJs).toContain('testi-company-logo');
    // Testimonials page grid + static fallback images
    expect(testiHtml).toContain('id="testimonials-grid"');
    expect(testiHtml).toContain('testi-avatar-img');
    expect(testiHtml).toContain('assets/infinix.jpeg');
    // Homepage carousel target still present
    expect(homeHtml).toContain('id="testi-track"');
    // Admin form fields
    expect(adminJs).toContain('company_logo');
    expect(adminJs).toContain('Client Photo (shown in testimonial card)');
    // CSS
    expect(css).toContain('.testi-avatar-img');
    expect(css).toContain('.testi-company-logo');
    expect(css).toContain('.testi-stars');
  });
});
