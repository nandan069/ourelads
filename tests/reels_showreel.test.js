/**
 * OUREL ADS — Sliding Reels + Showcase Reel Tests
 * Admin-managed videos with server-side compression (sharp WebP images,
 * ffmpeg MP4 + generated posters) that must not hurt site speed.
 */
const request = require('supertest');
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { initDatabase, seedDatabase, ensureDefaultReelVideos, ensureShowreelDefaults } = require('../server/database/init');
const publicRoutes = require('../server/routes/public');
const authRoutes = require('../server/routes/auth');
const adminRoutes = require('../server/routes/admin');
const { authMiddleware } = require('../server/middleware/auth');
const { isFFmpegAvailable } = require('../server/utils/mediaProcessor');
const Database = require('better-sqlite3');

jest.setTimeout(120000);

const hasFfmpeg = isFFmpegAvailable();
const uploadDir = path.join(__dirname, '..', 'public', 'uploads');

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

function cleanupUpload(filename) {
  if (!filename) return;
  for (const name of [filename, `${path.basename(filename, path.extname(filename))}-poster.webp`]) {
    try { fs.unlinkSync(path.join(uploadDir, name)); } catch (_) { }
  }
}

describe('Sliding Reels (admin-managed)', () => {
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

  test('seeded reels are linked to shipped video files and posters', async () => {
    const res = await request(app).get('/api/reels');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    const seekho = res.body.find(r => r.brand === 'Seekho');
    expect(seekho).toBeDefined();
    expect(seekho.video_url).toBe('/assets/reels/seekho.mp4');
    expect(seekho.video).toBe('/assets/reels/seekho.mp4');
    expect(seekho.poster).toBe('/assets/reels/seekho.jpg');
    // All shipped showcase brands present (incl. backfilled Dainik/Jar/Upgrad/HabitGold)
    const brands = res.body.map(r => r.brand);
    ['Dainik Bhaskar', 'Jar', 'Upgrad', 'HabitGold', 'Vyapar'].forEach(b => expect(brands).toContain(b));
  });

  test('admin can change a sliding reel video/poster and the public API reflects it', async () => {
    const listRes = await request(app)
      .get('/api/admin/reels')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    const seekho = listRes.body.data.find(r => r.brand === 'Seekho');
    expect(seekho).toBeDefined();

    const updateRes = await request(app)
      .put(`/api/admin/reels/${seekho.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ video_url: '/uploads/admin-chosen-reel.mp4', thumbnail: '/uploads/admin-chosen-poster.webp' });
    expect(updateRes.status).toBe(200);

    const publicRes = await request(app).get('/api/reels');
    const updated = publicRes.body.find(r => r.brand === 'Seekho');
    expect(updated.video).toBe('/uploads/admin-chosen-reel.mp4');
    expect(updated.poster).toBe('/uploads/admin-chosen-poster.webp');
  });

  test('admin can add a new sliding reel (video alias) and it appears publicly; unsafe video URL rejected', async () => {
    const badRes = await request(app)
      .post('/api/admin/reels')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Bad', brand: 'BadBrand', video_url: 'javascript:alert(1)', status: 'published' });
    expect(badRes.status).toBe(400);

    const createRes = await request(app)
      .post('/api/admin/reels')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'New Campaign', brand: 'TestBrand', category: 'Performance', video: '/uploads/testbrand-reel.mp4', poster: '/uploads/testbrand-poster.webp', status: 'published', sort_order: 99 });
    expect(createRes.status).toBe(201);

    const publicRes = await request(app).get('/api/reels');
    expect(publicRes.body.some(r => r.brand === 'TestBrand' && r.video === '/uploads/testbrand-reel.mp4')).toBe(true);

    const delRes = await request(app)
      .delete(`/api/admin/reels/${createRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(200);
  });

  test('draft reels are not returned by the public API', async () => {
    const createRes = await request(app)
      .post('/api/admin/reels')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Hidden Reel', brand: 'HiddenBrand', video_url: '/uploads/hidden.mp4', status: 'draft' });
    expect(createRes.status).toBe(201);
    const publicRes = await request(app).get('/api/reels');
    expect(publicRes.body.some(r => r.brand === 'HiddenBrand')).toBe(false);
    await request(app)
      .delete(`/api/admin/reels/${createRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
  });
});

describe('Showcase Reel (admin-managed)', () => {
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

  test('homepage work defaults include showreel video/poster keys', async () => {
    const res = await request(app).get('/api/homepage');
    expect(res.status).toBe(200);
    expect(res.body.work).toBeDefined();
    expect(res.body.work.showreel_video_url).toBe('');
    expect(res.body.work.showreel_poster_url).toBe('/assets/reels/brand-live.jpg');
  });

  test('admin can set the showcase reel video/poster via Homepage Work', async () => {
    const before = await request(app).get('/api/homepage');
    const work = { ...before.body.work, showreel_video_url: '/uploads/showreel-final.mp4', showreel_poster_url: '/uploads/showreel-poster.webp' };

    const putRes = await request(app)
      .put('/api/admin/homepage/work')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(work);
    expect(putRes.status).toBe(200);

    const after = await request(app).get('/api/homepage');
    expect(after.body.work.showreel_video_url).toBe('/uploads/showreel-final.mp4');
    expect(after.body.work.showreel_poster_url).toBe('/uploads/showreel-poster.webp');
  });

  test('backfill restores old-style DBs but respects admin deletions', () => {
    const memDb = new Database(':memory:');
    memDb.pragma('foreign_keys = ON');
    initDatabase(memDb, { allowContactIdempotencySchema: true });
    seedDatabase(memDb);

    // Simulate a pre-feature database.
    memDb.prepare('UPDATE reels SET video_url = NULL').run();
    memDb.prepare("DELETE FROM reels WHERE brand = 'Dainik Bhaskar'").run();
    const workRow = memDb.prepare("SELECT content FROM homepage_content WHERE section = 'work'").get();
    const oldWork = JSON.parse(workRow.content);
    delete oldWork.showreel_video_url;
    delete oldWork.showreel_poster_url;
    memDb.prepare("UPDATE homepage_content SET content = ? WHERE section = 'work'").run(JSON.stringify(oldWork));

    ensureDefaultReelVideos(memDb);
    ensureShowreelDefaults(memDb);

    const seekho = memDb.prepare("SELECT video_url, thumbnail FROM reels WHERE brand = 'Seekho'").get();
    expect(seekho.video_url).toBe('/assets/reels/seekho.mp4');
    expect(memDb.prepare("SELECT COUNT(*) as c FROM reels WHERE brand = 'Dainik Bhaskar'").get().c).toBe(1);
    const restoredWork = JSON.parse(memDb.prepare("SELECT content FROM homepage_content WHERE section = 'work'").get().content);
    expect(restoredWork.showreel_poster_url).toBe('/assets/reels/brand-live.jpg');

    // Admin deletes Jar; subsequent backfill must not resurrect it.
    memDb.prepare("DELETE FROM reels WHERE brand = 'Jar'").run();
    ensureDefaultReelVideos(memDb);
    expect(memDb.prepare("SELECT COUNT(*) as c FROM reels WHERE brand = 'Jar'").get().c).toBe(0);

    memDb.close();
  });
});

describe('Media compression uploads', () => {
  let app, db, adminToken;
  const uploaded = [];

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
    uploaded.forEach(cleanupUpload);
  });

  test('image uploads are compressed to WebP', async () => {
    const sharp = require('sharp');
    const pngBuffer = await sharp({
      create: { width: 2000, height: 1000, channels: 3, background: { r: 90, g: 40, b: 180 } },
    }).png().toBuffer();

    const res = await request(app)
      .post('/api/admin/media')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('file', pngBuffer, { filename: 'compression-test.png', contentType: 'image/png' });

    expect(res.status).toBe(201);
    expect(res.body.url).toMatch(/\.webp$/);
    expect(res.body.compressed).toBe(true);
    expect(res.body.size).toBeLessThan(res.body.original_size);
    expect(fs.existsSync(path.join(uploadDir, res.body.filename))).toBe(true);
    uploaded.push(res.body.filename);
  });

  (hasFfmpeg ? test : test.skip)('video uploads are compressed to MP4 with a generated poster', async () => {
    const tmpVideo = path.join(os.tmpdir(), `reel-test-${Date.now()}.mp4`);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=1280x720:rate=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', tmpVideo], { timeout: 60000 });
    const videoBuffer = fs.readFileSync(tmpVideo);
    try { fs.unlinkSync(tmpVideo); } catch (_) { }

    const res = await request(app)
      .post('/api/admin/media/video')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'reel')
      .attach('file', videoBuffer, { filename: 'raw-reel.mp4', contentType: 'video/mp4' });

    expect(res.status).toBe(201);
    expect(res.body.url).toMatch(/\.mp4$/);
    expect(res.body.compressed).toBe(true);
    expect(res.body.size).toBeLessThan(res.body.original_size);
    expect(res.body.poster_url).toMatch(/-poster\.webp$/);
    expect(fs.existsSync(path.join(uploadDir, res.body.filename))).toBe(true);
    expect(fs.existsSync(path.join(uploadDir, path.basename(res.body.poster_url)))).toBe(true);
    uploaded.push(res.body.filename);
  });

  test('frontend and admin wiring for reels/showreel is present', () => {
    const root = path.join(__dirname, '..');
    const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
    const js = fs.readFileSync(path.join(root, 'public', 'main.js'), 'utf8');
    const adminJs = fs.readFileSync(path.join(root, 'admin', 'js', 'admin.js'), 'utf8');
    const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');

    expect(html).toContain('id="showreel-poster"');
    expect(js).toContain('showreel_video_url');
    expect(js).toContain('FALLBACK_REEL_ASSETS');
    expect(js).toContain('preload="none"');
    expect(adminJs).toContain('uploadVideoForField');
    expect(adminJs).toContain('/api/admin/media/video');
    expect(adminJs).toContain("type: 'video'");
    expect(dockerfile).toContain('ffmpeg');
  });
});
