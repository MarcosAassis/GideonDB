CREATE TABLE connection_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  group_id TEXT,
  name TEXT NOT NULL,
  engine TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  database_name TEXT,
  schema_name TEXT,
  service_name TEXT,
  sid TEXT,
  connection_mode TEXT,
  username TEXT NOT NULL,
  ssl_mode TEXT,
  auth_mode TEXT,
  encrypt INTEGER NOT NULL DEFAULT 0,
  trust_server_certificate INTEGER NOT NULL DEFAULT 0,
  read_only INTEGER NOT NULL DEFAULT 0,
  connect_timeout_secs INTEGER NOT NULL,
  statement_timeout_secs INTEGER NOT NULL,
  password_stored INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (group_id) REFERENCES connection_groups(id) ON DELETE SET NULL,
  CHECK (engine IN ('postgres', 'oracle', 'sqlserver')),
  CHECK (port BETWEEN 1 AND 65535)
);

CREATE INDEX idx_connections_group ON connections(group_id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO settings (key, value) VALUES
  ('theme', 'system'),
  ('connect_timeout_secs', '15'),
  ('statement_timeout_secs', '30'),
  ('sidebar_width', '300');
