-- Schema v58: persistent participants and per-member read markers for shared threads.

CREATE TABLE IF NOT EXISTS thread_members (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id     TEXT NOT NULL REFERENCES threads(thread_id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role          TEXT NOT NULL DEFAULT 'member',
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  joined_at     INTEGER NOT NULL,
  last_active   INTEGER NOT NULL DEFAULT 0,
  UNIQUE(thread_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_thread_members_thread
  ON thread_members(thread_id);
CREATE INDEX IF NOT EXISTS idx_thread_members_user
  ON thread_members(user_id);

-- Existing shared threads keep their creator as the first participant.
INSERT OR IGNORE INTO thread_members(
  thread_id, user_id, role, last_read_seq, joined_at, last_active
)
SELECT thread_id, user_id, 'owner', 0, created_at, last_active
FROM threads
WHERE visibility = 'workspace';

UPDATE thread_members SET last_read_seq = COALESCE(
  (SELECT MAX(seq) FROM thread_messages WHERE thread_id = thread_members.thread_id), 0
);

UPDATE _schema_version SET version = 58;
