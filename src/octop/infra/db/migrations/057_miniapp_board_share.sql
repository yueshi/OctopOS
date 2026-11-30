-- Schema v57: workspace-shared MiniApp boards.
--
-- Existing boards stay personal (workspace_id NULL, visibility='private').
-- Sharing writes the target team workspace; layout/app access remains governed
-- by the MiniApp ACL when a member opens a tile.

ALTER TABLE miniapp_boards ADD COLUMN workspace_id TEXT;
ALTER TABLE miniapp_boards ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';
ALTER TABLE miniapp_boards ADD COLUMN shared_by INTEGER;
ALTER TABLE miniapp_boards ADD COLUMN shared_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_miniapp_boards_workspace
  ON miniapp_boards(workspace_id, visibility, updated_at DESC);

UPDATE _schema_version SET version = 57;
