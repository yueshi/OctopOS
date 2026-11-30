-- Schema v57: workspace-shared MiniApp boards (PostgreSQL).

ALTER TABLE miniapp_boards ADD COLUMN IF NOT EXISTS workspace_id TEXT;
ALTER TABLE miniapp_boards ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'private';
ALTER TABLE miniapp_boards ADD COLUMN IF NOT EXISTS shared_by INTEGER;
ALTER TABLE miniapp_boards ADD COLUMN IF NOT EXISTS shared_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_miniapp_boards_workspace
  ON miniapp_boards(workspace_id, visibility, updated_at DESC);

UPDATE _schema_version SET version = 57;
