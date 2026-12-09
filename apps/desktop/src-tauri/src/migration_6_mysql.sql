CREATE TABLE connections_v6 (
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
  CHECK (engine IN ('postgres', 'oracle', 'sqlserver', 'mysql')),
  CHECK (port BETWEEN 1 AND 65535)
);

INSERT INTO connections_v6 (
  id, group_id, name, engine, host, port, database_name, schema_name, service_name, sid,
  connection_mode, username, ssl_mode, auth_mode, encrypt, trust_server_certificate,
  read_only, connect_timeout_secs, statement_timeout_secs, password_stored, created_at, updated_at
)
SELECT id, group_id, name, engine, host, port, database_name, schema_name, service_name, sid,
       connection_mode, username, ssl_mode, auth_mode, encrypt, trust_server_certificate,
       read_only, connect_timeout_secs, statement_timeout_secs, password_stored, created_at, updated_at
FROM connections;

DROP TABLE connections;
ALTER TABLE connections_v6 RENAME TO connections;
CREATE INDEX idx_connections_group ON connections(group_id);
