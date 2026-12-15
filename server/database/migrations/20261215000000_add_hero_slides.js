/**
 * Migration: Add hero_slides table (3 auto-sliding homepage hero images, admin-editable)
 * Created: 2026-12-15T00:00:00.000Z
 */

const DEFAULT_HERO_SLIDES = [
  { title: 'Hero Slide 1', image: 'hero_bg.jpg', alt_text: 'Ourel Ads production studio', sort_order: 1 },
  { title: 'Hero Slide 2', image: 'assets/who-we-are.jpg', alt_text: 'Ourel Ads team at work', sort_order: 2 },
  { title: 'Hero Slide 3', image: 'assets/why-choose.jpg', alt_text: 'Creative production studio', sort_order: 3 },
];

function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS hero_slides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT,
      image TEXT NOT NULL,
      alt_text TEXT,
      link_url TEXT,
      sort_order INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_hero_slides_active ON hero_slides(is_active, sort_order);
  `);

  const existing = db.prepare('SELECT COUNT(*) as c FROM hero_slides').get();
  if (!existing || existing.c === 0) {
    const stmt = db.prepare('INSERT INTO hero_slides (title, image, alt_text, sort_order, is_active) VALUES (?, ?, ?, ?, 1)');
    DEFAULT_HERO_SLIDES.forEach(s => stmt.run(s.title, s.image, s.alt_text, s.sort_order));
  }
}

function down(db) {
  db.exec(`
    DROP TABLE IF EXISTS hero_slides;
  `);
}

module.exports = { up, down };
