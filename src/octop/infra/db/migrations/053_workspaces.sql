-- Schema v53: collaboration workspaces (P1 kernel).
--
-- A workspace is a collaboration boundary, not a tenant. Every platform member
-- gets one system-managed personal workspace (`ws_u<user_id>`); team workspaces
-- are created by members. New `workspace_id` columns are nullable so legacy and
-- system rows stay valid; new writes fill them in the service layer.
--
-- The runner applies `_ensure_workspace_schema` idempotently for both dialects,
-- so this file is the canonical DDL and the helper must stay equivalent.
--
-- Deliberately unchanged: `agents.is_shared` and the upstream user-group grants.
-- Platform-level audience and workspace-level sharing are orthogonal.

CREATE TABLE IF NOT EXISTS workspaces (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id        TEXT NOT NULL UNIQUE,
  name                TEXT NOT NULL DEFAULT '',
  kind                TEXT NOT NULL DEFAULT 'team', -- personal | team
  created_by_user_id  INTEGER,                     -- audit only; never authorizes
  status              TEXT NOT NULL DEFAULT 'active', -- active | archived
  settings_json       TEXT NOT NULL DEFAULT '{}',
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspaces_kind_status
  ON workspaces(kind, status);

CREATE TABLE IF NOT EXISTS workspace_members (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id  TEXT NOT NULL
    REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role          TEXT NOT NULL DEFAULT 'member', -- owner | admin | member | viewer
  status        TEXT NOT NULL DEFAULT 'active', -- active | removed
  invited_by    INTEGER,
  joined_at     INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE(workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_workspace_members_user
  ON workspace_members(user_id, status);
CREATE INDEX IF NOT EXISTS idx_workspace_members_ws_role
  ON workspace_members(workspace_id, role, status);

-- ── Existing tables: additive, nullable, with defaults ───────────────────────

ALTER TABLE agents ADD COLUMN workspace_id TEXT;
ALTER TABLE agents ADD COLUMN workspace_shared INTEGER NOT NULL DEFAULT 0;

ALTER TABLE threads ADD COLUMN workspace_id TEXT;
ALTER TABLE threads ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';
ALTER TABLE threads ADD COLUMN shared_by INTEGER;
ALTER TABLE threads ADD COLUMN shared_at INTEGER;

ALTER TABLE light_apps ADD COLUMN workspace_id TEXT;
ALTER TABLE light_apps ADD COLUMN workspace_default_role TEXT NOT NULL DEFAULT 'view';

ALTER TABLE usage_log ADD COLUMN workspace_id TEXT;
ALTER TABLE usage_log ADD COLUMN billing_subject TEXT; -- user | workspace

ALTER TABLE audit_log ADD COLUMN workspace_id TEXT;

CREATE INDEX IF NOT EXISTS idx_agents_workspace ON agents(workspace_id);
CREATE INDEX IF NOT EXISTS idx_agents_workspace_shared
  ON agents(workspace_id, workspace_shared);
CREATE INDEX IF NOT EXISTS idx_threads_workspace ON threads(workspace_id);
CREATE INDEX IF NOT EXISTS idx_light_apps_workspace ON light_apps(workspace_id);
CREATE INDEX IF NOT EXISTS idx_usage_log_workspace ON usage_log(workspace_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_workspace ON audit_log(workspace_id, ts);

-- ── Backfill: personal workspaces + owner member rows ────────────────────────

INSERT INTO workspaces(
  workspace_id, name, kind, created_by_user_id, status, settings_json,
  created_at, updated_at
)
SELECT 'ws_u' || CAST(u.id AS TEXT), '', 'personal', u.id, 'active', '{}',
       CAST(strftime('%s', 'now') AS INTEGER), CAST(strftime('%s', 'now') AS INTEGER)
FROM users u
WHERE u.kind = 'member'
  AND NOT EXISTS (
    SELECT 1 FROM workspaces w
    WHERE w.workspace_id = 'ws_u' || CAST(u.id AS TEXT)
  );

INSERT INTO workspace_members(
  workspace_id, user_id, role, status, joined_at, created_at, updated_at
)
SELECT w.workspace_id, w.created_by_user_id, 'owner', 'active',
       w.created_at, w.created_at, w.updated_at
FROM workspaces w
WHERE w.kind = 'personal'
  AND w.created_by_user_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM workspace_members m
    WHERE m.workspace_id = w.workspace_id
      AND m.user_id = w.created_by_user_id
  );

-- ── Backfill: existing agents / apps stay in their creator's personal space ──

UPDATE agents
SET workspace_id = 'ws_u' || CAST(user_id AS TEXT)
WHERE user_id IS NOT NULL
  AND workspace_id IS NULL
  AND EXISTS (
    SELECT 1 FROM workspaces w
    WHERE w.workspace_id = 'ws_u' || CAST(agents.user_id AS TEXT)
  );

UPDATE light_apps
SET workspace_id = (
  SELECT a.workspace_id FROM agents a WHERE a.agent_id = light_apps.agent_id
)
WHERE workspace_id IS NULL
  AND EXISTS (
    SELECT 1 FROM agents a
    WHERE a.agent_id = light_apps.agent_id AND a.workspace_id IS NOT NULL
  );

-- Team hosts are never platform-shared (`TEAM_NOT_SHAREABLE`). Normal data
-- cannot reach this; repair rows left by older builds and keep an audit trail.
INSERT INTO audit_log(ts, actor, action, target, payload)
SELECT CAST(strftime('%s', 'now') AS INTEGER), '_system', 'agent.team_unshare',
       agent_id, '{"reason":"TEAM_NOT_SHAREABLE"}'
FROM agents
WHERE kind = 'team' AND is_shared = 1;

UPDATE agents SET is_shared = 0 WHERE kind = 'team' AND is_shared = 1;

UPDATE _schema_version SET version = 53;
