-- Schema v55: MiniApp event import watermarks.
-- Event-driven replace imports must not let an older snapshot overwrite a
-- newer one. The watermark is scoped by app + table + external source.

CREATE TABLE IF NOT EXISTS light_app_import_watermarks (
  app_id           TEXT NOT NULL REFERENCES light_apps(app_id) ON DELETE CASCADE,
  table_key        TEXT NOT NULL,
  source_key       TEXT NOT NULL,
  snapshot_version INTEGER NOT NULL DEFAULT 0,
  occurred_at      INTEGER NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL,
  PRIMARY KEY (app_id, table_key, source_key)
);

CREATE INDEX IF NOT EXISTS idx_light_app_import_watermarks_updated
  ON light_app_import_watermarks(updated_at);

UPDATE _schema_version SET version = 55;
