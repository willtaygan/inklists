-- epoch changes when a copy is restored, so every phone starts its copy over.
CREATE TABLE counter (
  id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, purged_rev INTEGER NOT NULL, epoch TEXT NOT NULL
) STRICT;
INSERT INTO counter VALUES (1, 0, 0, lower(hex(randomblob(8))));

CREATE TABLE people (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, password_hash TEXT,
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)), created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id),
  expires_at INTEGER NOT NULL, used_at INTEGER
) STRICT;
CREATE TABLE devices (
  id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id), token_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('web','app')), label TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, revoked_at INTEGER
) STRICT;
CREATE TABLE login_attempts (id INTEGER PRIMARY KEY, key TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
CREATE INDEX login_attempts_key ON login_attempts(key, at);

-- Every mergeable field carries: _at (when it was edited, server ms), _rev (revision that wrote it),
-- _op (the change that wrote it) and _dev (the device that wrote it). src/Sync.php explains the rules.
CREATE TABLE lists (
  id TEXT PRIMARY KEY, created_by TEXT NOT NULL REFERENCES people(id), created_at INTEGER NOT NULL,
  audience TEXT NOT NULL DEFAULT 'everyone' CHECK (audience IN ('everyone','chosen')),
  name TEXT NOT NULL, name_at INTEGER NOT NULL, name_rev INTEGER NOT NULL, name_op TEXT NOT NULL, name_dev TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
  archived_at INTEGER NOT NULL, archived_rev INTEGER NOT NULL, archived_op TEXT NOT NULL, archived_dev TEXT NOT NULL,
  rev INTEGER NOT NULL
) STRICT;
CREATE INDEX lists_rev ON lists(rev);
-- Version 1 has no screen for this: who may see a list whose audience is 'chosen'. Giving someone access
-- must also raise the rev of the list and its items, or their phone will not be sent the older rows.
CREATE TABLE list_people (
  list_id TEXT NOT NULL REFERENCES lists(id), person_id TEXT NOT NULL REFERENCES people(id),
  PRIMARY KEY (list_id, person_id)
) STRICT;
CREATE TABLE items (
  id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES lists(id),
  created_by TEXT NOT NULL REFERENCES people(id), created_at INTEGER NOT NULL,
  text TEXT NOT NULL, text_at INTEGER NOT NULL, text_rev INTEGER NOT NULL, text_op TEXT NOT NULL, text_dev TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0,1)),
  done_at INTEGER NOT NULL, done_rev INTEGER NOT NULL, done_op TEXT NOT NULL, done_dev TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0,1)),
  deleted_at INTEGER NOT NULL, deleted_rev INTEGER NOT NULL, deleted_op TEXT NOT NULL, deleted_dev TEXT NOT NULL,
  cleared INTEGER NOT NULL DEFAULT 0 CHECK (cleared IN (0,1)), -- removed by "Clear ticked", not one by one
  changed_by TEXT NOT NULL REFERENCES people(id), rev INTEGER NOT NULL
) STRICT;
CREATE INDEX items_rev ON items(rev);
CREATE INDEX items_list ON items(list_id);

-- One row per change received, so a resend after a lost reply is answered, not applied twice.
CREATE TABLE applied_ops (op_id TEXT PRIMARY KEY, device_id TEXT NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
CREATE INDEX applied_ops_at ON applied_ops(at);
