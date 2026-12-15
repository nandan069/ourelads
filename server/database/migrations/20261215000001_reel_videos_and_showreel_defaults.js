/**
 * Migration: Link seeded reels to shipped video files + showreel defaults
 * (admin-editable sliding reels & showcase reel). Idempotent.
 * Created: 2026-12-15T00:00:00.000Z
 */

function up(db) {
  const { ensureDefaultReelVideos, ensureShowreelDefaults } = require('../init');
  ensureDefaultReelVideos(db);
  ensureShowreelDefaults(db);
}

function down(db) {
  // Data backfill only; no schema change to roll back.
  try {
    db.prepare("UPDATE reels SET video_url = NULL WHERE video_url LIKE '%/assets/reels/%'").run();
  } catch (_) { }
}

module.exports = { up, down };
