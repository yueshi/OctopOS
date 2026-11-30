-- Schema v54: shared workspace files + invite links (P2).
--
-- ``workspace_files`` is an INDEX over the shared content backend, not the
-- file bytes. The bytes live under ``~/.octop/shared_workspaces/<id>/shared/``;
-- the index can be rebuilt. ``version`` is the If-Match token; ``sha256`` is a
-- content fingerprint for stale detection, not an ETag for directories.
--
-- Invite tokens are stored as hashes only. Personal spaces do not create
-- invites; the service rejects them.

CREATE TABLE IF NOT EXISTS workspace_files (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id       TEXT NOT NULL UNIQUE,
  workspace_id  TEXT NOT NULL
    REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  path          TEXT NOT NULL,                 -- normalized POSIX path under shared/
  kind          TEXT NOT NULL DEFAULT 'file',  -- file | dir
  size          INTEGER NOT NULL DEFAULT 0,
  sha256        TEXT NOT NULL DEFAULT '',
  version       INTEGER NOT NULL DEFAULT 1,
  meta_json     TEXT NOT NULL DEFAULT '{}',
  created_by    INTEGER,
  updated_by    INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_files_active_path
  ON workspace_files(workspace_id, path) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_workspace_files_path
  ON workspace_files(workspace_id, path);

CREATE TABLE IF NOT EXISTS workspace_invites (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  invite_id     TEXT NOT NULL UNIQUE,
  workspace_id  TEXT NOT NULL
    REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE,
  role          TEXT NOT NULL DEFAULT 'member', -- member | viewer | admin
  created_by    INTEGER NOT NULL,
  expires_at    INTEGER,
  max_uses      INTEGER NOT NULL DEFAULT 1,
  used_count    INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active', -- active | revoked | exhausted
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspace_invites_ws
  ON workspace_invites(workspace_id, status);

UPDATE _schema_version SET version = 54;
