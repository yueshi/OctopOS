-- Schema v54: MiniApp artifact metadata.
-- Artifact bytes live in the app workspace; this table is the control-plane
-- index used for listing, ACL, quotas and public-link sharing.

CREATE TABLE IF NOT EXISTS light_app_artifacts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  artifact_id     TEXT NOT NULL UNIQUE,
  app_id          TEXT NOT NULL REFERENCES light_apps(app_id) ON DELETE CASCADE,
  table_key       TEXT NOT NULL DEFAULT '',
  row_id          TEXT NOT NULL DEFAULT '',
  kind            TEXT NOT NULL DEFAULT 'file',
  name            TEXT NOT NULL,
  mime            TEXT NOT NULL DEFAULT 'application/octet-stream',
  bytes           INTEGER NOT NULL DEFAULT 0,
  sha256          TEXT NOT NULL DEFAULT '',
  storage_path    TEXT NOT NULL,
  visibility      TEXT NOT NULL DEFAULT 'private',
  source          TEXT NOT NULL DEFAULT 'human_upload',
  metadata_json   TEXT NOT NULL DEFAULT '{}',
  created_by      INTEGER NOT NULL,
  agent_id        TEXT NOT NULL DEFAULT '',
  task_id         TEXT NOT NULL DEFAULT '',
  expires_at      INTEGER,
  retention_days  INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_light_app_artifacts_app
  ON light_app_artifacts(app_id, created_at);
CREATE INDEX IF NOT EXISTS idx_light_app_artifacts_row
  ON light_app_artifacts(app_id, table_key, row_id);
CREATE INDEX IF NOT EXISTS idx_light_app_artifacts_expiry
  ON light_app_artifacts(expires_at);
