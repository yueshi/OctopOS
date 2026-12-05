-- Schema v53: MiniApp render profile.
-- Empty means a legacy app; it keeps the html2d behavior.

ALTER TABLE light_apps ADD COLUMN IF NOT EXISTS render_json TEXT NOT NULL DEFAULT '';
