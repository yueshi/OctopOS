-- Schema v55: Workspace memory (P3).
--
-- The control-plane table is the source of truth; the FTS index is
-- rebuildable. Only team workspaces use it. ``atom_id`` points at the
-- optional octop-memory semantic index and may stay NULL until reindexed.
--
-- The runner also applies ``_ensure_workspace_memory_schema`` idempotently so
-- databases whose recorded version skipped this file still repair.

CREATE TABLE IF NOT EXISTS workspace_memory_entries (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id        TEXT NOT NULL UNIQUE,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  content         TEXT NOT NULL,
  summary         TEXT NOT NULL DEFAULT '',
  source_kind     TEXT NOT NULL DEFAULT 'manual', -- manual | agent | import | system
  source_ref      TEXT,
  author_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'active', -- active | needs_review | deprecated | deleted
  pii             INTEGER NOT NULL DEFAULT 0,
  confidence      REAL,
  meta_json       TEXT NOT NULL DEFAULT '{}',
  atom_id         TEXT,
  dedupe_key      TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_workspace_memory_ws_status
  ON workspace_memory_entries(workspace_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_workspace_memory_ws_atom
  ON workspace_memory_entries(workspace_id, atom_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_memory_dedupe
  ON workspace_memory_entries(workspace_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE VIRTUAL TABLE IF NOT EXISTS workspace_memory_fts USING fts5(
  content,
  summary,
  content='workspace_memory_entries',
  content_rowid='id',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS workspace_memory_ai AFTER INSERT ON workspace_memory_entries BEGIN
  INSERT INTO workspace_memory_fts(rowid, content, summary)
  VALUES (new.id, new.content, new.summary);
END;
CREATE TRIGGER IF NOT EXISTS workspace_memory_ad AFTER DELETE ON workspace_memory_entries BEGIN
  INSERT INTO workspace_memory_fts(workspace_memory_fts, rowid, content, summary)
  VALUES ('delete', old.id, old.content, old.summary);
END;
CREATE TRIGGER IF NOT EXISTS workspace_memory_au AFTER UPDATE ON workspace_memory_entries BEGIN
  INSERT INTO workspace_memory_fts(workspace_memory_fts, rowid, content, summary)
  VALUES ('delete', old.id, old.content, old.summary);
  INSERT INTO workspace_memory_fts(rowid, content, summary)
  VALUES (new.id, new.content, new.summary);
END;

UPDATE _schema_version SET version = 55;
