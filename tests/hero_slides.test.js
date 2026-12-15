/**
 * OUREL ADS — Hero Slides Tests
 * 3 auto-sliding homepage hero images, editable from the admin panel.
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

describe('Hero Slides', () => {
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

  test('hero_slides table exists and is seeded with 3 active slides', () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name);
    expect(tables).toContain('hero_slides');

    const rows = db.prepare('SELECT * FROM hero_slides WHERE is_active = 1 ORDER BY sort_order ASC, id ASC').all();
    expect(rows).toHaveLength(3);
    expect(rows[0].image).toBe('hero_bg.jpg');
    expect(rows[1].image).toBeTruthy();
    expect(rows[2].image).toBeTruthy();
  });

  test('GET /api/hero-slides returns the 3 active slides in order', async () => {
    const res = await request(app).get('/api/hero-slides');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(3);
    expect(res.body[0].image).toBe('hero_bg.jpg');
    expect(res.body[0].image_url).toBe('hero_bg.jpg');
    expect(res.body[0].sort_order).toBeLessThan(res.body[1].sort_order);
  });

  test('GET /api/homepage includes hero_slides', async () => {
    const res = await request(app).get('/api/homepage');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.hero_slides)).toBe(true);
    expect(res.body.hero_slides).toHaveLength(3);
  });

  test('admin hero-slides endpoints require authentication', async () => {
    const res = await request(app).get('/api/admin/hero-slides');
    expect(res.status).toBe(401);
  });

  test('admin can change a hero slide image and the public API reflects it', async () => {
    const listRes = await request(app)
      .get('/api/admin/hero-slides')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.length).toBeGreaterThanOrEqual(3);

    const firstId = listRes.body.data[0].id;
    const updateRes = await request(app)
      .put(`/api/admin/hero-slides/${firstId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ image: '/uploads/admin-chosen-hero.jpg', alt_text: 'Admin chosen hero' });
    expect(updateRes.status).toBe(200);

    const publicRes = await request(app).get('/api/hero-slides');
    expect(publicRes.body[0].image).toBe('/uploads/admin-chosen-hero.jpg');
    expect(publicRes.body[0].alt_text).toBe('Admin chosen hero');
  });

  test('creating a hero slide without an image is rejected', async () => {
    const res = await request(app)
      .post('/api/admin/hero-slides')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'No image slide' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/image is required/i);
  });

  test('admin can create an inactive slide via image_url alias; it stays off the public slider', async () => {
    const createRes = await request(app)
      .post('/api/admin/hero-slides')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Extra hidden slide', image_url: '/uploads/hidden-hero.jpg', is_active: 0, sort_order: 99 });
    expect(createRes.status).toBe(201);
    expect(createRes.body.id).toBeDefined();

    const publicRes = await request(app).get('/api/hero-slides');
    expect(publicRes.body.some(s => s.image === '/uploads/hidden-hero.jpg')).toBe(false);

    const delRes = await request(app)
      .delete(`/api/admin/hero-slides/${createRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(200);
  });

  test('homepage hero markup and slider logic are present', () => {
    const root = path.join(__dirname, '..');
    const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
    const js = fs.readFileSync(path.join(root, 'public', 'main.js'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8');
    const adminJs = fs.readFileSync(path.join(root, 'admin', 'js', 'admin.js'), 'utf8');

    expect(html).toContain('id="hero-slides"');
    expect(html.match(/class="hero-slide[ "]/g) || []).toHaveLength(3);
    expect(js).toContain("/hero-slides");
    expect(js).toContain('hero-dot');
    expect(css).toContain('.hero-slide.active');
    expect(adminJs).toContain('heroSlideFields');
    expect(adminJs).toContain('hero-slides');
  });
});
