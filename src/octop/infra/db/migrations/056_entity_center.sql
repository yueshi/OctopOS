-- Schema v56: Entity Center (P4 kernel).
--
-- Workspace-level ontology + entities/aliases/links/bindings. Application rows
-- remain authoritative for their own fields; entities only own identity and
-- shared properties. The runner also applies `_ensure_entity_center_schema`
-- idempotently so databases whose recorded version skipped this file repair.

CREATE TABLE IF NOT EXISTS ontologies (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ontology_id     TEXT NOT NULL UNIQUE,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft', -- draft | active | retired
  schema_json     TEXT NOT NULL,
  created_by      INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  activated_at    INTEGER,
  UNIQUE(workspace_id, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ontologies_active
  ON ontologies(workspace_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS entity_type_sources (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id     TEXT NOT NULL UNIQUE,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  type_key      TEXT NOT NULL,
  app_id        TEXT NOT NULL REFERENCES light_apps(app_id) ON DELETE CASCADE,
  table_key     TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE(workspace_id, type_key)
);

CREATE TABLE IF NOT EXISTS entities (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id       TEXT NOT NULL UNIQUE,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  type_key        TEXT NOT NULL,
  entity_key      TEXT NOT NULL,
  canonical_name  TEXT NOT NULL DEFAULT '',
  properties_json TEXT NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL DEFAULT 'active', -- active | merged | deleted
  merged_into     TEXT,
  source_kind     TEXT NOT NULL DEFAULT 'manual',
  source_ref      TEXT,
  version         INTEGER NOT NULL DEFAULT 1,
  created_by      INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_entities_active_key
  ON entities(workspace_id, type_key, entity_key) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_entities_type_status
  ON entities(workspace_id, type_key, status);
CREATE INDEX IF NOT EXISTS idx_entities_merged_into
  ON entities(merged_into);

CREATE TABLE IF NOT EXISTS entity_aliases (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  alias_id          TEXT NOT NULL UNIQUE,
  workspace_id      TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  type_key          TEXT NOT NULL,
  entity_id         TEXT NOT NULL REFERENCES entities(entity_id) ON DELETE CASCADE,
  alias             TEXT NOT NULL,
  normalized_alias  TEXT NOT NULL,
  source_kind       TEXT NOT NULL DEFAULT 'manual',
  source_ref        TEXT,
  created_at        INTEGER NOT NULL,
  UNIQUE(workspace_id, type_key, normalized_alias)
);

CREATE TABLE IF NOT EXISTS entity_links (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id         TEXT NOT NULL UNIQUE,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  relation_key    TEXT NOT NULL,
  src_entity_id   TEXT NOT NULL REFERENCES entities(entity_id) ON DELETE CASCADE,
  dst_entity_id   TEXT NOT NULL REFERENCES entities(entity_id) ON DELETE CASCADE,
  properties_json TEXT NOT NULL DEFAULT '{}',
  source_kind     TEXT NOT NULL DEFAULT 'manual',
  source_ref      TEXT,
  confidence      REAL NOT NULL DEFAULT 1.0,
  status          TEXT NOT NULL DEFAULT 'active', -- active | deleted
  valid_from      INTEGER,
  valid_to        INTEGER,
  created_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_entity_links_active
  ON entity_links(workspace_id, relation_key, src_entity_id, dst_entity_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_entity_links_src
  ON entity_links(workspace_id, src_entity_id, status);
CREATE INDEX IF NOT EXISTS idx_entity_links_dst
  ON entity_links(workspace_id, dst_entity_id, status);

CREATE TABLE IF NOT EXISTS entity_bindings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  binding_id    TEXT NOT NULL UNIQUE,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  entity_id     TEXT NOT NULL REFERENCES entities(entity_id) ON DELETE CASCADE,
  app_id        TEXT NOT NULL REFERENCES light_apps(app_id) ON DELETE CASCADE,
  table_key     TEXT NOT NULL,
  row_id        TEXT NOT NULL,
  column_name   TEXT NOT NULL DEFAULT '',
  binding_kind  TEXT NOT NULL DEFAULT 'record', -- record | reference
  source_hash   TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE(app_id, table_key, row_id, column_name, binding_kind)
);
CREATE INDEX IF NOT EXISTS idx_entity_bindings_entity
  ON entity_bindings(entity_id);
CREATE INDEX IF NOT EXISTS idx_entity_bindings_row
  ON entity_bindings(app_id, table_key, row_id);

ALTER TABLE light_app_tables ADD COLUMN entity_type TEXT;
ALTER TABLE light_app_tables ADD COLUMN entity_mode TEXT NOT NULL DEFAULT 'none';
ALTER TABLE light_app_tables ADD COLUMN entity_key_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE light_app_tables ADD COLUMN entity_map_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE light_app_tables ADD COLUMN entity_ontology_version INTEGER;

UPDATE _schema_version SET version = 56;
