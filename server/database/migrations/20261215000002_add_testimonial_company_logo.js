/**
 * Migration: Add testimonials.company_logo (client image on testimonial cards)
 * Created: 2026-12-15T00:00:00.000Z
 */

function up(db) {
  const cols = db.prepare('PRAGMA table_info(testimonials)').all().map(c => c.name);
  if (cols.length && !cols.includes('photo')) {
    db.exec(`ALTER TABLE testimonials ADD COLUMN photo TEXT;`);
  }
  if (cols.length && !cols.includes('company_logo')) {
    db.exec(`ALTER TABLE testimonials ADD COLUMN company_logo TEXT;`);
  }
}

function down(db) {
  // SQLite column drop requires table rebuild; column is nullable/unused on rollback.
}

module.exports = { up, down };
