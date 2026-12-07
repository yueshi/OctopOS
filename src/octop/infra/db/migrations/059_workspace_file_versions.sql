-- Schema v59: immutable versions of shared workspace files and path ACLs.
--
-- ``workspace_files`` remains the current-content index. The version table
-- records prior bytes so owner/admin can inspect and restore them. Bytes are
-- stored content-addressed under the workspace's ``versions/`` directory; this
-- table is metadata only.

CREATE TABLE IF NOT EXISTS workspace_file_versions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id   TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  path           TEXT NOT NULL,
  version        INTEGER NOT NULL,
  sha256         TEXT NOT NULL,
  size           INTEGER NOT NULL,
  actor_user_id  INTEGER,
  storage_key    TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  UNIQUE(workspace_id, path, version, sha256)
);

CREATE INDEX IF NOT EXISTS idx_workspace_file_versions_path
  ON workspace_file_versions(workspace_id, path, created_at DESC, id DESC);

-- Per-folder minimum roles. ``path`` is a normalized shared-root prefix
-- ("." is the root); the most specific matching rule wins. Owner/admin
-- always bypass; these roles only restrict member/viewer access.
CREATE TABLE IF NOT EXISTS workspace_path_acl (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  path         TEXT NOT NULL,
  read_role    TEXT NOT NULL DEFAULT 'viewer',
  write_role   TEXT NOT NULL DEFAULT 'member',
  created_by   INTEGER,
  updated_by   INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE(workspace_id, path)
);

CREATE INDEX IF NOT EXISTS idx_workspace_path_acl_ws
  ON workspace_path_acl(workspace_id, path);

-- Workspace-owned connector instances. NULL keeps the existing personal or
-- globally shared ownership; a team workspace id makes the instance visible
-- to active members and manageable by workspace admins.
ALTER TABLE connectors ADD COLUMN workspace_id TEXT
  REFERENCES workspaces(workspace_id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_connectors_workspace
  ON connectors(workspace_id, status);

UPDATE _schema_version SET version = 59;
