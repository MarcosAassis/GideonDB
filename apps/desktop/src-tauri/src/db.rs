use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::error::AppError;
use crate::models::{
    AppSettings, AssistantConversation, AssistantConversationSummary, AssistantMessageRecord, AssistantSnippet,
    Engine, HistoryEntry, ScriptEntry, ScriptGroup, ThemePreference, UpdateSettingsRequest,
};

const THEME: &str = "theme";
const CONNECT_TIMEOUT: &str = "connect_timeout_secs";
const STATEMENT_TIMEOUT: &str = "statement_timeout_secs";
const SIDEBAR_WIDTH: &str = "sidebar_width";
const NEWS_SEEN_VERSION: &str = "news_seen_version";
const MCP_CONNECTION_IDS: &str = "mcp_connection_ids";

const SELECT_CONNECTION: &str = "
    SELECT id, group_id, name, engine, host, port, database_name, schema_name,
           service_name, sid, connection_mode, username, ssl_mode, auth_mode,
           encrypt, trust_server_certificate, read_only, connect_timeout_secs,
           statement_timeout_secs, password_stored, created_at, updated_at
    FROM connections
";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupRecord {
    pub id: String,
    pub name: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionRecord {
    pub id: String,
    pub group_id: Option<String>,
    pub name: String,
    pub engine: String,
    pub host: String,
    pub port: i64,
    pub database_name: Option<String>,
    pub schema_name: Option<String>,
    pub service_name: Option<String>,
    pub sid: Option<String>,
    pub connection_mode: Option<String>,
    pub username: String,
    pub ssl_mode: Option<String>,
    pub auth_mode: Option<String>,
    pub encrypt: bool,
    pub trust_server_certificate: bool,
    pub read_only: bool,
    pub connect_timeout_secs: i64,
    pub statement_timeout_secs: i64,
    pub password_stored: bool,
    pub created_at: String,
    pub updated_at: String,
}

pub struct Database {
    conn: Connection,
    path: PathBuf,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, AppError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        let mut database = Self {
            conn,
            path: path.to_path_buf(),
        };
        database.initialize()?;
        Ok(database)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn initialize(&mut self) -> Result<(), AppError> {
        self.conn.busy_timeout(Duration::from_secs(3))?;
        self.conn.execute_batch(
            "
            PRAGMA foreign_keys = ON;
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY
            );
            ",
        )?;
        let version: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )?;
        if version < 1 {
            let tx = self.conn.transaction()?;
            tx.execute_batch(include_str!("schema.sql"))?;
            tx.execute("INSERT INTO schema_migrations (version) VALUES (1)", [])?;
            tx.commit()?;
        }
        if version < 2 {
            let tx = self.conn.transaction()?;
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS query_history (
                    id TEXT PRIMARY KEY,
                    connection_id TEXT,
                    connection_name TEXT NOT NULL,
                    engine TEXT NOT NULL,
                    sql TEXT NOT NULL,
                    status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'cancelled')),
                    row_count INTEGER,
                    duration_ms INTEGER,
                    error_message TEXT,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS query_history_created ON query_history (created_at DESC);
                INSERT INTO schema_migrations (version) VALUES (2);
                ",
            )?;
            tx.commit()?;
        }
        if version < 3 {
            let tx = self.conn.transaction()?;
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS favorites (
                    connection_id TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS scripts (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    engine TEXT NOT NULL,
                    connection_id TEXT,
                    sql TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS scripts_updated ON scripts (updated_at DESC);
                INSERT INTO schema_migrations (version) VALUES (3);
                ",
            )?;
            tx.commit()?;
        }
        if version < 4 {
            let tx = self.conn.transaction()?;
            tx.execute_batch(
                "
                ALTER TABLE scripts ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
                INSERT INTO schema_migrations (version) VALUES (4);
                ",
            )?;
            tx.commit()?;
        }
        if version < 5 {
            let tx = self.conn.transaction()?;
            tx.execute_batch(
                "
                ALTER TABLE query_history ADD COLUMN database_name TEXT;
                ALTER TABLE scripts ADD COLUMN database_name TEXT;
                INSERT INTO schema_migrations (version) VALUES (5);
                ",
            )?;
            tx.commit()?;
        }
        if version < 6 {
            // Reconstrói a tabela sem acionar o ON DELETE CASCADE dos favoritos.
            self.conn.pragma_update(None, "foreign_keys", false)?;
            let migration = (|| -> Result<(), AppError> {
                let tx = self.conn.transaction()?;
                tx.execute_batch(include_str!("migration_6_mysql.sql"))?;
                let has_orphans: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
                    [],
                    |row| row.get(0),
                )?;
                if has_orphans {
                    return Err(AppError::message("A migração encontrou relações inválidas nos dados locais."));
                }
                tx.execute("INSERT INTO schema_migrations (version) VALUES (6)", [])?;
                tx.commit()?;
                Ok(())
            })();
            let restore_foreign_keys = self.conn.pragma_update(None, "foreign_keys", true);
            migration?;
            restore_foreign_keys?;
        }
        if version < 7 {
            let tx = self.conn.transaction()?;
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS script_groups (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    sort_order INTEGER NOT NULL,
                    created_at TEXT NOT NULL
                );
                ALTER TABLE scripts ADD COLUMN file_path TEXT;
                ALTER TABLE scripts ADD COLUMN group_id TEXT;
                INSERT INTO schema_migrations (version) VALUES (7);
                ",
            )?;
            tx.commit()?;
        }
        if version < 8 {
            let tx = self.conn.transaction()?;
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS assistant_conversations (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS assistant_conversations_updated ON assistant_conversations (updated_at DESC);
                CREATE TABLE IF NOT EXISTS assistant_messages (
                    id TEXT PRIMARY KEY,
                    conversation_id TEXT NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
                    position INTEGER NOT NULL,
                    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
                    content TEXT NOT NULL,
                    UNIQUE (conversation_id, position)
                );
                CREATE INDEX IF NOT EXISTS assistant_messages_conversation ON assistant_messages (conversation_id, position);
                CREATE TABLE IF NOT EXISTS assistant_snippets (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    conversation_id TEXT REFERENCES assistant_conversations(id) ON DELETE SET NULL,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS assistant_snippets_created ON assistant_snippets (created_at DESC);
                INSERT INTO schema_migrations (version) VALUES (8);
                ",
            )?;
            tx.commit()?;
        }
        if version < 9 {
            let tx = self.conn.transaction()?;
            tx.execute_batch(
                "
                ALTER TABLE assistant_conversations ADD COLUMN is_temporary INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE assistant_conversations ADD COLUMN expires_at TEXT;
                CREATE INDEX IF NOT EXISTS assistant_conversations_expiration ON assistant_conversations (expires_at);
                INSERT INTO schema_migrations (version) VALUES (9);
                ",
            )?;
            tx.commit()?;
        }
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        self.conn.execute(
            "DELETE FROM assistant_conversations
             WHERE is_temporary = 1 AND expires_at IS NOT NULL AND expires_at <= ?1",
            [now],
        )?;
        Ok(())
    }

    pub fn list_groups(&self) -> Result<Vec<GroupRecord>, AppError> {
        let mut statement = self.conn.prepare(
            "SELECT id, name, sort_order, created_at, updated_at
             FROM connection_groups
             ORDER BY sort_order, name COLLATE NOCASE",
        )?;
        let rows = statement.query_map([], read_group)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }

    pub fn group_exists(&self, id: &str) -> Result<bool, AppError> {
        let found: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM connection_groups WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    pub fn next_group_order(&self) -> Result<i64, AppError> {
        let order: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM connection_groups",
            [],
            |row| row.get(0),
        )?;
        Ok(order)
    }

    pub fn insert_group(&self, group: &GroupRecord) -> Result<(), AppError> {
        self.conn.execute(
            "INSERT INTO connection_groups (id, name, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![group.id, group.name, group.sort_order, group.created_at, group.updated_at],
        )?;
        Ok(())
    }

    pub fn rename_group(&self, id: &str, name: &str, updated_at: &str) -> Result<bool, AppError> {
        let changed = self.conn.execute(
            "UPDATE connection_groups SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params![name, updated_at, id],
        )?;
        Ok(changed > 0)
    }

    pub fn delete_group(&self, id: &str) -> Result<bool, AppError> {
        let changed = self.conn.execute("DELETE FROM connection_groups WHERE id = ?1", [id])?;
        Ok(changed > 0)
    }

    pub fn list_connections(&self) -> Result<Vec<ConnectionRecord>, AppError> {
        let mut statement = self
            .conn
            .prepare(&format!("{SELECT_CONNECTION} ORDER BY name COLLATE NOCASE"))?;
        let rows = statement.query_map([], read_connection)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }

    pub fn get_connection(&self, id: &str) -> Result<Option<ConnectionRecord>, AppError> {
        let mut statement = self.conn.prepare(&format!("{SELECT_CONNECTION} WHERE id = ?1"))?;
        let mut rows = statement.query([id])?;
        if let Some(row) = rows.next()? {
            Ok(Some(read_connection(row)?))
        } else {
            Ok(None)
        }
    }

    pub fn insert_connection(&self, connection: &ConnectionRecord) -> Result<(), AppError> {
        let encrypt = i64::from(connection.encrypt);
        let trust = i64::from(connection.trust_server_certificate);
        let read_only = i64::from(connection.read_only);
        let stored = i64::from(connection.password_stored);
        self.conn.execute(
            "INSERT INTO connections (
                id, group_id, name, engine, host, port, database_name, schema_name,
                service_name, sid, connection_mode, username, ssl_mode, auth_mode,
                encrypt, trust_server_certificate, read_only, connect_timeout_secs,
                statement_timeout_secs, password_stored, created_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                ?9, ?10, ?11, ?12, ?13, ?14,
                ?15, ?16, ?17, ?18,
                ?19, ?20, ?21, ?22
             )",
            params![
                connection.id,
                connection.group_id,
                connection.name,
                connection.engine,
                connection.host,
                connection.port,
                connection.database_name,
                connection.schema_name,
                connection.service_name,
                connection.sid,
                connection.connection_mode,
                connection.username,
                connection.ssl_mode,
                connection.auth_mode,
                encrypt,
                trust,
                read_only,
                connection.connect_timeout_secs,
                connection.statement_timeout_secs,
                stored,
                connection.created_at,
                connection.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn update_connection(&self, connection: &ConnectionRecord) -> Result<bool, AppError> {
        let changed = self.conn.execute(
            "UPDATE connections SET
                group_id = ?1,
                name = ?2,
                engine = ?3,
                host = ?4,
                port = ?5,
                database_name = ?6,
                schema_name = ?7,
                service_name = ?8,
                sid = ?9,
                connection_mode = ?10,
                username = ?11,
                ssl_mode = ?12,
                auth_mode = ?13,
                encrypt = ?14,
                trust_server_certificate = ?15,
                read_only = ?16,
                connect_timeout_secs = ?17,
                statement_timeout_secs = ?18,
                password_stored = ?19,
                updated_at = ?20
             WHERE id = ?21",
            params![
                connection.group_id,
                connection.name,
                connection.engine,
                connection.host,
                connection.port,
                connection.database_name,
                connection.schema_name,
                connection.service_name,
                connection.sid,
                connection.connection_mode,
                connection.username,
                connection.ssl_mode,
                connection.auth_mode,
                i64::from(connection.encrypt),
                i64::from(connection.trust_server_certificate),
                i64::from(connection.read_only),
                connection.connect_timeout_secs,
                connection.statement_timeout_secs,
                i64::from(connection.password_stored),
                connection.updated_at,
                connection.id,
            ],
        )?;
        Ok(changed > 0)
    }

    pub fn delete_connection(&self, id: &str) -> Result<bool, AppError> {
        let changed = self.conn.execute("DELETE FROM connections WHERE id = ?1", [id])?;
        Ok(changed > 0)
    }

    pub fn load_settings(&self) -> Result<AppSettings, AppError> {
        Ok(AppSettings {
            theme: match self.setting(THEME)?.as_deref() {
                Some("dark") => ThemePreference::Dark,
                Some("light") => ThemePreference::Light,
                _ => ThemePreference::System,
            },
            connect_timeout_secs: self.clamped(CONNECT_TIMEOUT, 15, 1, 120)?,
            statement_timeout_secs: self.clamped(STATEMENT_TIMEOUT, 30, 1, 3600)?,
            sidebar_width: self.clamped(SIDEBAR_WIDTH, 300, 240, 480)?,
            news_seen_version: self.setting(NEWS_SEEN_VERSION)?.filter(|value| version_ok(value)),
            mcp_connection_ids: self.mcp_ids()?,
        })
    }

    pub fn save_settings(&self, input: &UpdateSettingsRequest) -> Result<AppSettings, AppError> {
        if let Some(theme) = input.theme {
            self.set_setting(THEME, theme.as_str())?;
        }
        if let Some(value) = input.connect_timeout_secs {
            if !(1..=120).contains(&value) {
                return Err(AppError::message(
                    "O timeout de conexão precisa estar entre 1 e 120 segundos.",
                ));
            }
            self.set_setting(CONNECT_TIMEOUT, &value.to_string())?;
        }
        if let Some(value) = input.statement_timeout_secs {
            if !(1..=3600).contains(&value) {
                return Err(AppError::message(
                    "O timeout de comando precisa estar entre 1 e 3600 segundos.",
                ));
            }
            self.set_setting(STATEMENT_TIMEOUT, &value.to_string())?;
        }
        if let Some(value) = input.sidebar_width {
            if !(240..=480).contains(&value) {
                return Err(AppError::message(
                    "A largura da barra lateral precisa estar entre 240 e 480 pixels.",
                ));
            }
            self.set_setting(SIDEBAR_WIDTH, &value.to_string())?;
        }
        if let Some(value) = &input.news_seen_version {
            if !version_ok(value) {
                return Err(AppError::message("Versão inválida."));
            }
            self.set_setting(NEWS_SEEN_VERSION, value)?;
        }
        if let Some(ids) = &input.mcp_connection_ids {
            let clean = sanitize_mcp_ids(ids)?;
            self.set_setting(MCP_CONNECTION_IDS, &serde_json::to_string(&clean).unwrap_or_else(|_| "[]".to_string()))?;
        }
        self.load_settings()
    }

    fn mcp_ids(&self) -> Result<Vec<String>, AppError> {
        let Some(raw) = self.setting(MCP_CONNECTION_IDS)? else {
            return Ok(Vec::new());
        };
        let parsed = serde_json::from_str::<Vec<String>>(&raw).unwrap_or_default();
        Ok(sanitize_mcp_ids(&parsed).unwrap_or_default())
    }

    fn setting(&self, key: &str) -> Result<Option<String>, AppError> {
        self.conn
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| row.get(0))
            .optional()
            .map_err(AppError::from)
    }

    fn set_setting(&self, key: &str, value: &str) -> Result<(), AppError> {
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    fn clamped(&self, key: &str, default: u32, min: u32, max: u32) -> Result<u32, AppError> {
        let Some(raw) = self.setting(key)? else {
            return Ok(default);
        };
        let parsed = raw.parse::<u32>().unwrap_or(default);
        Ok(parsed.clamp(min, max))
    }
}

fn version_ok(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 32
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'))
}

fn sanitize_mcp_ids(ids: &[String]) -> Result<Vec<String>, AppError> {
    if ids.len() > 200 {
        return Err(AppError::message("Há conexões demais liberadas para o agente."));
    }
    let mut seen = Vec::new();
    for id in ids {
        let id = id.trim();
        if id.is_empty() {
            continue;
        }
        if id.len() > 80 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Err(AppError::message("Identificador de conexão inválido para o agente."));
        }
        if !seen.iter().any(|current: &String| current == id) {
            seen.push(id.to_string());
        }
    }
    Ok(seen)
}

fn read_group(row: &rusqlite::Row<'_>) -> rusqlite::Result<GroupRecord> {
    Ok(GroupRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        sort_order: row.get(2)?,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
    })
}

fn read_connection(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConnectionRecord> {
    Ok(ConnectionRecord {
        id: row.get(0)?,
        group_id: row.get(1)?,
        name: row.get(2)?,
        engine: row.get(3)?,
        host: row.get(4)?,
        port: row.get(5)?,
        database_name: row.get(6)?,
        schema_name: row.get(7)?,
        service_name: row.get(8)?,
        sid: row.get(9)?,
        connection_mode: row.get(10)?,
        username: row.get(11)?,
        ssl_mode: row.get(12)?,
        auth_mode: row.get(13)?,
        encrypt: row.get::<_, i64>(14)? != 0,
        trust_server_certificate: row.get::<_, i64>(15)? != 0,
        read_only: row.get::<_, i64>(16)? != 0,
        connect_timeout_secs: row.get(17)?,
        statement_timeout_secs: row.get(18)?,
        password_stored: row.get::<_, i64>(19)? != 0,
        created_at: row.get(20)?,
        updated_at: row.get(21)?,
    })
}

pub struct NewHistory<'a> {
    pub id: &'a str,
    pub connection_id: &'a str,
    pub connection_name: &'a str,
    pub engine: &'a str,
    pub database: Option<&'a str>,
    pub sql: &'a str,
    pub status: &'a str,
    pub row_count: Option<i64>,
    pub duration_ms: Option<i64>,
    pub error_message: Option<&'a str>,
    pub created_at: &'a str,
}

impl Database {
    pub fn insert_history(&self, entry: &NewHistory<'_>) -> Result<(), AppError> {
        self.conn.execute(
            "INSERT INTO query_history (
                id, connection_id, connection_name, engine, sql, status,
                row_count, duration_ms, error_message, created_at, database_name
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                entry.id,
                entry.connection_id,
                entry.connection_name,
                entry.engine,
                entry.sql,
                entry.status,
                entry.row_count,
                entry.duration_ms,
                entry.error_message,
                entry.created_at,
                entry.database,
            ],
        )?;
        Ok(())
    }

    pub fn list_history(&self, limit: i64) -> Result<Vec<HistoryEntry>, AppError> {
        let cap = limit.clamp(1, 200);
        let mut statement = self.conn.prepare(
            "SELECT id, connection_id, connection_name, engine, sql, status,
                    row_count, duration_ms, error_message, created_at, database_name
             FROM query_history
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?1",
        )?;
        let rows = statement.query_map([cap], |row| {
            let engine_name: String = row.get(3)?;
            let engine = Engine::parse(&engine_name).map_err(|_| {
                rusqlite::Error::InvalidColumnType(3, "engine".to_string(), rusqlite::types::Type::Text)
            })?;
            Ok(HistoryEntry {
                id: row.get(0)?,
                connection_id: row.get(1)?,
                connection_name: row.get(2)?,
                engine,
                sql: row.get(4)?,
                status: row.get(5)?,
                row_count: row.get(6)?,
                duration_ms: row.get(7)?,
                error_message: row.get(8)?,
                created_at: row.get(9)?,
                database: row.get(10)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }

    pub fn clear_history(&self) -> Result<(), AppError> {
        self.conn.execute("DELETE FROM query_history", [])?;
        Ok(())
    }

    pub fn list_assistant_conversations(&self, limit: i64) -> Result<Vec<AssistantConversationSummary>, AppError> {
        self.purge_expired_assistant_conversations()?;
        let cap = limit.clamp(1, 200);
        let mut statement = self.conn.prepare(
            "SELECT c.id, c.title, c.created_at, c.updated_at, c.is_temporary, c.expires_at, COUNT(m.id)
             FROM assistant_conversations c
             LEFT JOIN assistant_messages m ON m.conversation_id = c.id
             GROUP BY c.id, c.title, c.created_at, c.updated_at, c.is_temporary, c.expires_at
             ORDER BY c.updated_at DESC, c.rowid DESC
             LIMIT ?1",
        )?;
        let rows = statement.query_map([cap], |row| {
            Ok(AssistantConversationSummary {
                id: row.get(0)?,
                title: row.get(1)?,
                created_at: row.get(2)?,
                updated_at: row.get(3)?,
                temporary: row.get::<_, i64>(4)? != 0,
                expires_at: row.get(5)?,
                message_count: row.get(6)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }

    pub fn get_assistant_conversation(&self, id: &str) -> Result<Option<AssistantConversation>, AppError> {
        self.purge_expired_assistant_conversations()?;
        let Some(summary) = self
            .conn
            .query_row(
                "SELECT c.id, c.title, c.created_at, c.updated_at, c.is_temporary, c.expires_at, COUNT(m.id)
                 FROM assistant_conversations c
                 LEFT JOIN assistant_messages m ON m.conversation_id = c.id
                 WHERE c.id = ?1
                 GROUP BY c.id, c.title, c.created_at, c.updated_at, c.is_temporary, c.expires_at",
                [id],
                |row| {
                    Ok(AssistantConversationSummary {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        created_at: row.get(2)?,
                        updated_at: row.get(3)?,
                        temporary: row.get::<_, i64>(4)? != 0,
                        expires_at: row.get(5)?,
                        message_count: row.get(6)?,
                    })
                },
            )
            .optional()?
        else {
            return Ok(None);
        };
        let mut statement = self.conn.prepare(
            "SELECT id, role, content
             FROM assistant_messages
             WHERE conversation_id = ?1
             ORDER BY position, rowid",
        )?;
        let rows = statement.query_map([id], |row| {
            Ok(AssistantMessageRecord {
                id: row.get(0)?,
                role: row.get(1)?,
                content: row.get(2)?,
            })
        })?;
        let messages = rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)?;
        Ok(Some(AssistantConversation {
            id: summary.id,
            title: summary.title,
            created_at: summary.created_at,
            updated_at: summary.updated_at,
            message_count: summary.message_count,
            temporary: summary.temporary,
            expires_at: summary.expires_at,
            messages,
        }))
    }

    pub fn save_assistant_conversation(
        &self,
        id: &str,
        title: &str,
        messages: &[AssistantMessageRecord],
        temporary: bool,
    ) -> Result<AssistantConversationSummary, AppError> {
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let expires_at = temporary.then(|| {
            (chrono::Utc::now() + chrono::Duration::hours(24))
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
        });
        let tx = self.conn.unchecked_transaction()?;
        let created_at: Option<String> = tx
            .query_row("SELECT created_at FROM assistant_conversations WHERE id = ?1", [id], |row| row.get(0))
            .optional()?;
        tx.execute(
            "INSERT INTO assistant_conversations (id, title, created_at, updated_at, is_temporary, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
                 title = excluded.title,
                 updated_at = excluded.updated_at,
                 is_temporary = excluded.is_temporary,
                 expires_at = excluded.expires_at",
            params![id, title, created_at.as_deref().unwrap_or(&now), now, temporary as i64, expires_at],
        )?;
        tx.execute("DELETE FROM assistant_messages WHERE conversation_id = ?1", [id])?;
        for (position, message) in messages.iter().enumerate() {
            let message_id = message
                .id
                .as_deref()
                .filter(|value| !value.trim().is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            tx.execute(
                "INSERT INTO assistant_messages (id, conversation_id, position, role, content)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![message_id, id, position as i64, message.role, message.content],
            )?;
        }
        tx.commit()?;
        self.get_assistant_conversation(id)
            .and_then(|conversation| conversation.map(|item| AssistantConversationSummary {
                id: item.id,
                title: item.title,
                created_at: item.created_at,
                updated_at: item.updated_at,
                message_count: item.message_count,
                temporary: item.temporary,
                expires_at: item.expires_at,
            }).ok_or_else(|| AppError::message("A conversa da assistente não foi encontrada após salvar.")))
    }

    fn purge_expired_assistant_conversations(&self) -> Result<(), AppError> {
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        self.conn.execute(
            "DELETE FROM assistant_conversations
             WHERE is_temporary = 1 AND expires_at IS NOT NULL AND expires_at <= ?1",
            [now],
        )?;
        Ok(())
    }

    pub fn delete_assistant_conversation(&self, id: &str) -> Result<(), AppError> {
        self.conn.execute("DELETE FROM assistant_conversations WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn list_assistant_snippets(&self, limit: i64) -> Result<Vec<AssistantSnippet>, AppError> {
        self.purge_expired_assistant_conversations()?;
        let cap = limit.clamp(1, 200);
        let mut statement = self.conn.prepare(
            "SELECT id, title, content, conversation_id, created_at
             FROM assistant_snippets
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?1",
        )?;
        let rows = statement.query_map([cap], |row| {
            Ok(AssistantSnippet {
                id: row.get(0)?,
                title: row.get(1)?,
                content: row.get(2)?,
                conversation_id: row.get(3)?,
                created_at: row.get(4)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }

    pub fn save_assistant_snippet(
        &self,
        id: &str,
        title: &str,
        content: &str,
        conversation_id: Option<&str>,
    ) -> Result<AssistantSnippet, AppError> {
        let created_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        self.conn.execute(
            "INSERT INTO assistant_snippets (id, title, content, conversation_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, title, content, conversation_id, created_at],
        )?;
        Ok(AssistantSnippet {
            id: id.to_string(),
            title: title.to_string(),
            content: content.to_string(),
            conversation_id: conversation_id.map(ToOwned::to_owned),
            created_at,
        })
    }

    pub fn delete_assistant_snippet(&self, id: &str) -> Result<(), AppError> {
        self.conn.execute("DELETE FROM assistant_snippets WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn list_favorites(&self) -> Result<Vec<String>, AppError> {
        let mut statement = self.conn.prepare(
            "SELECT connection_id FROM favorites ORDER BY created_at, connection_id",
        )?;
        let rows = statement.query_map([], |row| row.get(0))?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }

    pub fn set_favorite(&self, connection_id: &str, created_at: &str, favorite: bool) -> Result<(), AppError> {
        if favorite {
            self.conn.execute(
                "INSERT INTO favorites (connection_id, created_at) VALUES (?1, ?2)
                 ON CONFLICT(connection_id) DO NOTHING",
                params![connection_id, created_at],
            )?;
        } else {
            self.conn.execute("DELETE FROM favorites WHERE connection_id = ?1", [connection_id])?;
        }
        Ok(())
    }

    pub fn list_scripts(&self, limit: i64) -> Result<Vec<ScriptEntry>, AppError> {
        let cap = limit.clamp(1, 200);
        let mut statement = self.conn.prepare(
            "SELECT id, name, engine, connection_id, sql, favorite, created_at, updated_at, database_name, file_path, group_id
             FROM scripts
             ORDER BY updated_at DESC, name COLLATE NOCASE
             LIMIT ?1",
        )?;
        let rows = statement.query_map([cap], |row| {
            let engine_name: String = row.get(2)?;
            let engine = Engine::parse(&engine_name).map_err(|_| {
                rusqlite::Error::InvalidColumnType(2, "engine".to_string(), rusqlite::types::Type::Text)
            })?;
            let favorite: i64 = row.get(5)?;
            Ok(ScriptEntry {
                id: row.get(0)?,
                name: row.get(1)?,
                engine,
                connection_id: row.get(3)?,
                sql: row.get(4)?,
                favorite: favorite != 0,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
                database: row.get(8)?,
                file_path: row.get(9)?,
                group_id: row.get(10)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }

    pub fn save_script(&self, mut script: ScriptEntry) -> Result<ScriptEntry, AppError> {
        let (favorite, created_at) = self.conn.query_row(
            "INSERT INTO scripts (id, name, engine, connection_id, sql, favorite, created_at, updated_at, database_name, file_path, group_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                engine = excluded.engine,
                connection_id = excluded.connection_id,
                sql = excluded.sql,
                favorite = scripts.favorite OR excluded.favorite,
                updated_at = excluded.updated_at,
                database_name = excluded.database_name,
                file_path = excluded.file_path,
                group_id = excluded.group_id
             RETURNING favorite, created_at",
            params![
                script.id,
                script.name,
                script.engine.as_str(),
                script.connection_id,
                script.sql,
                script.favorite,
                script.created_at,
                script.updated_at,
                script.database,
                script.file_path,
                script.group_id,
            ],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        script.favorite = favorite;
        script.created_at = created_at;
        Ok(script)
    }

    pub fn set_script_favorite(&self, id: &str, favorite: bool) -> Result<bool, AppError> {
        let changed = self.conn.execute(
            "UPDATE scripts SET favorite = ?1 WHERE id = ?2",
            params![favorite, id],
        )?;
        Ok(changed > 0)
    }

    pub fn delete_script(&self, id: &str) -> Result<bool, AppError> {
        let changed = self.conn.execute("DELETE FROM scripts WHERE id = ?1", [id])?;
        Ok(changed > 0)
    }

    pub fn list_script_groups(&self) -> Result<Vec<ScriptGroup>, AppError> {
        let mut statement = self.conn.prepare(
            "SELECT id, name, sort_order, created_at FROM script_groups ORDER BY sort_order, name COLLATE NOCASE",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(ScriptGroup {
                id: row.get(0)?,
                name: row.get(1)?,
                sort_order: row.get(2)?,
                created_at: row.get(3)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }

    pub fn create_script_group(&self, name: &str, now: &str) -> Result<ScriptGroup, AppError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(AppError::message("Informe o nome do grupo."));
        }
        if name.chars().count() > 80 {
            return Err(AppError::message("O nome do grupo pode ter no máximo 80 caracteres."));
        }
        let taken: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM script_groups WHERE name = ?1 COLLATE NOCASE)",
            [name],
            |row| row.get(0),
        )?;
        if taken {
            return Err(AppError::message("Já existe um grupo com esse nome."));
        }
        let sort_order: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM script_groups",
            [],
            |row| row.get(0),
        )?;
        let group = ScriptGroup {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.to_string(),
            sort_order,
            created_at: now.to_string(),
        };
        self.conn.execute(
            "INSERT INTO script_groups (id, name, sort_order, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![group.id, group.name, group.sort_order, group.created_at],
        )?;
        Ok(group)
    }

    pub fn rename_script_group(&self, id: &str, name: &str) -> Result<bool, AppError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(AppError::message("Informe o nome do grupo."));
        }
        if name.chars().count() > 80 {
            return Err(AppError::message("O nome do grupo pode ter no máximo 80 caracteres."));
        }
        let taken: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM script_groups WHERE name = ?1 COLLATE NOCASE AND id <> ?2)",
            params![name, id],
            |row| row.get(0),
        )?;
        if taken {
            return Err(AppError::message("Já existe um grupo com esse nome."));
        }
        let changed = self.conn.execute(
            "UPDATE script_groups SET name = ?1 WHERE id = ?2",
            params![name, id],
        )?;
        Ok(changed > 0)
    }

    pub fn delete_script_group(&self, id: &str) -> Result<bool, AppError> {
        self.conn.execute("UPDATE scripts SET group_id = NULL WHERE group_id = ?1", [id])?;
        let changed = self.conn.execute("DELETE FROM script_groups WHERE id = ?1", [id])?;
        Ok(changed > 0)
    }

    pub fn set_script_group(&self, script_id: &str, group_id: Option<&str>) -> Result<bool, AppError> {
        if let Some(group_id) = group_id {
            let exists: bool = self.conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM script_groups WHERE id = ?1)",
                [group_id],
                |row| row.get(0),
            )?;
            if !exists {
                return Err(AppError::message("Grupo não encontrado."));
            }
        }
        let changed = self.conn.execute(
            "UPDATE scripts SET group_id = ?1 WHERE id = ?2",
            params![group_id, script_id],
        )?;
        Ok(changed > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::{AssistantMessageRecord, Connection, Database, Engine, NewHistory, ScriptEntry};

    #[test]
    fn migra_v4_sem_perder_historico_ou_script_favorito() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v4.sqlite");
        let legacy = Connection::open(&path).unwrap();
        legacy.execute_batch(include_str!("schema.sql")).unwrap();
        legacy
            .execute_batch(
                "
                CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);
                INSERT INTO schema_migrations VALUES (1), (2), (3), (4);
                CREATE TABLE query_history (
                    id TEXT PRIMARY KEY, connection_id TEXT, connection_name TEXT NOT NULL,
                    engine TEXT NOT NULL, sql TEXT NOT NULL,
                    status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'cancelled')),
                    row_count INTEGER, duration_ms INTEGER, error_message TEXT, created_at TEXT NOT NULL
                );
                CREATE INDEX query_history_created ON query_history (created_at DESC);
                CREATE TABLE scripts (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, engine TEXT NOT NULL, connection_id TEXT,
                    sql TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    favorite INTEGER NOT NULL DEFAULT 0
                );
                CREATE INDEX scripts_updated ON scripts (updated_at DESC);
                INSERT INTO query_history VALUES (
                    'h1', 'c1', 'Local', 'sqlserver', 'select 1', 'ok', 1, 4, NULL, '2026-12-08T12:00:00Z'
                );
                INSERT INTO scripts VALUES (
                    's1', 'Pedidos', 'sqlserver', 'c1', 'select 2',
                    '2026-12-08T12:00:00Z', '2026-12-08T12:05:00Z', 1
                );
                ",
            )
            .unwrap();
        drop(legacy);

        // A segunda abertura também verifica que a migração não é reaplicada.
        for _ in 0..2 {
            let database = Database::open(&path).unwrap();
            let history = database.list_history(200).unwrap();
            assert_eq!(history.len(), 1);
            assert_eq!(history[0].sql, "select 1");
            assert_eq!(history[0].connection_id.as_deref(), Some("c1"));
            assert_eq!(history[0].database, None);
            assert!(serde_json::to_value(&history[0]).unwrap()["database"].is_null());

            let scripts = database.list_scripts(200).unwrap();
            assert_eq!(scripts.len(), 1);
            assert_eq!(scripts[0].sql, "select 2");
            assert_eq!(scripts[0].connection_id.as_deref(), Some("c1"));
            assert!(scripts[0].favorite);
            assert_eq!(scripts[0].database, None);
            assert!(serde_json::to_value(&scripts[0]).unwrap()["database"].is_null());
        }
    }

    #[test]
    fn migra_v5_para_mysql_sem_perder_conexao_grupo_ou_favorito() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v5.sqlite");
        let legacy = Connection::open(&path).unwrap();
        legacy.execute_batch(include_str!("schema.sql")).unwrap();
        legacy.execute_batch(
            "
            CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);
            INSERT INTO schema_migrations VALUES (5);
            CREATE TABLE favorites (
                connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL
            );
            CREATE TABLE query_history (
                id TEXT PRIMARY KEY, connection_id TEXT, connection_name TEXT NOT NULL,
                engine TEXT NOT NULL, sql TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'cancelled')),
                row_count INTEGER, duration_ms INTEGER, error_message TEXT,
                created_at TEXT NOT NULL, database_name TEXT
            );
            CREATE INDEX query_history_created ON query_history (created_at DESC);
            CREATE TABLE scripts (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, engine TEXT NOT NULL, connection_id TEXT,
                sql TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                favorite INTEGER NOT NULL DEFAULT 0, database_name TEXT
            );
            CREATE INDEX scripts_updated ON scripts (updated_at DESC);
            INSERT INTO connection_groups VALUES ('g1', 'Equipe', 0, 'old', 'old');
            INSERT INTO connections (
                id, group_id, name, engine, host, port, username, connect_timeout_secs,
                statement_timeout_secs, password_stored, created_at, updated_at
            ) VALUES ('c1', 'g1', 'Local', 'postgres', 'localhost', 5432, 'ana', 15, 30, 1, 'old', 'old');
            INSERT INTO favorites VALUES ('c1', 'old');
            ",
        ).unwrap();
        drop(legacy);

        let database = Database::open(&path).unwrap();
        let previous = database.get_connection("c1").unwrap().unwrap();
        assert_eq!(previous.engine, "postgres");
        assert_eq!(previous.group_id.as_deref(), Some("g1"));
        assert!(previous.password_stored);
        assert_eq!(database.list_favorites().unwrap(), ["c1"]);
        database.conn.execute("UPDATE connections SET engine = 'mysql', port = 3306 WHERE id = 'c1'", []).unwrap();
        assert_eq!(database.get_connection("c1").unwrap().unwrap().engine, "mysql");

        assert!(database.delete_connection("c1").unwrap());
        assert!(database.list_favorites().unwrap().is_empty());
    }

    #[test]
    fn salva_carrega_e_exclui_conversa_e_trecho_da_assistente() {
        let dir = tempfile::tempdir().unwrap();
        let database = Database::open(&dir.path().join("assistant.sqlite")).unwrap();
        let summary = database
            .save_assistant_conversation(
                "conversation-01",
                "Diagnóstico de pedidos",
                &[
                    AssistantMessageRecord { id: None, role: "user".to_string(), content: "Por que falhou?".to_string() },
                    AssistantMessageRecord { id: None, role: "assistant".to_string(), content: "A coluna não existe.".to_string() },
                ],
                false,
            )
            .unwrap();
        assert_eq!(summary.message_count, 2);
        let loaded = database.get_assistant_conversation("conversation-01").unwrap().unwrap();
        assert_eq!(loaded.title, "Diagnóstico de pedidos");
        assert_eq!(loaded.messages[1].content, "A coluna não existe.");

        let snippet = database
            .save_assistant_snippet("snippet-01", "Causa", "A coluna não existe.", Some("conversation-01"))
            .unwrap();
        assert_eq!(database.list_assistant_snippets(20).unwrap()[0].id, snippet.id);
        database.delete_assistant_conversation("conversation-01").unwrap();
        assert!(database.get_assistant_conversation("conversation-01").unwrap().is_none());
        let remaining_snippet = database.list_assistant_snippets(20).unwrap();
        assert_eq!(remaining_snippet.len(), 1);
        assert_eq!(remaining_snippet[0].conversation_id, None);
    }

    #[test]
    fn remove_conversas_temporarias_expiradas_e_preserva_as_salvas() {
        let dir = tempfile::tempdir().unwrap();
        let database = Database::open(&dir.path().join("assistant-expiration.sqlite")).unwrap();
        let messages = [AssistantMessageRecord {
            id: None,
            role: "user".to_string(),
            content: "Temporaria".to_string(),
        }];
        database.save_assistant_conversation("temporary", "Temporaria", &messages, true).unwrap();
        database.save_assistant_conversation("saved", "Salva", &messages, false).unwrap();
        database.conn.execute(
            "UPDATE assistant_conversations SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = 'temporary'",
            [],
        ).unwrap();

        let conversations = database.list_assistant_conversations(20).unwrap();
        assert_eq!(conversations.len(), 1);
        assert_eq!(conversations[0].id, "saved");
        assert!(!conversations[0].temporary);
    }

    #[test]
    fn persiste_banco_opcional_do_historico_em_disco() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.sqlite");
        let database = Database::open(&path).unwrap();
        let cases = [
            ("h1", "ok", Some("Vendas 2026")),
            ("h2", "error", Some("Auditoria")),
            ("h3", "cancelled", Some("Estoque")),
            ("h4", "ok", None),
        ];
        for (id, status, selected) in cases {
            database
                .insert_history(&NewHistory {
                    id,
                    connection_id: "c1",
                    connection_name: "Local",
                    engine: "sqlserver",
                    database: selected,
                    sql: "select 1",
                    status,
                    row_count: None,
                    duration_ms: Some(4),
                    error_message: None,
                    created_at: "2026-12-08T12:00:00Z",
                })
                .unwrap();
        }
        drop(database);

        let database = Database::open(&path).unwrap();
        let rows = database.list_history(200).unwrap();
        assert_eq!(rows.len(), cases.len());
        for (id, status, selected) in cases {
            let entry = rows.iter().find(|row| row.id == id).unwrap();
            assert_eq!(entry.status, status);
            assert_eq!(entry.database.as_deref(), selected);
            assert_eq!(serde_json::to_value(entry).unwrap()["database"], serde_json::json!(selected));
        }
    }

    #[test]
    fn salva_banco_e_atualiza_script_sem_limpar_favorito() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.sqlite");
        let database = Database::open(&path).unwrap();
        let created_at = "2026-12-08T12:00:00Z";
        let script = ScriptEntry {
            id: "s1".into(),
            name: "Pedidos".into(),
            engine: Engine::SqlServer,
            connection_id: Some("c1".into()),
            database: Some("Vendas".into()),
            sql: "select 1".into(),
            favorite: true,
            file_path: None,
            group_id: None,
            created_at: created_at.into(),
            updated_at: created_at.into(),
        };
        let saved = database.save_script(script).unwrap();
        assert!(saved.favorite);
        assert_eq!(saved.database.as_deref(), Some("Vendas"));

        let updated = database
            .save_script(ScriptEntry {
                database: Some("Vendas 2026".into()),
                favorite: false,
                sql: "select 2".into(),
                created_at: "2026-12-08T12:05:00Z".into(),
                updated_at: "2026-12-08T12:05:00Z".into(),
                ..saved
            })
            .unwrap();
        assert!(updated.favorite);
        assert_eq!(updated.created_at, created_at);
        drop(database);

        let database = Database::open(&path).unwrap();
        let rows = database.list_scripts(200).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].favorite);
        assert_eq!(rows[0].sql, "select 2");
        assert_eq!(rows[0].database.as_deref(), Some("Vendas 2026"));
        assert_eq!(serde_json::to_value(&rows[0]).unwrap()["database"], "Vendas 2026");

        let cleared = database
            .save_script(ScriptEntry {
                database: None,
                favorite: false,
                ..updated
            })
            .unwrap();
        assert!(cleared.favorite);
        assert_eq!(database.list_scripts(200).unwrap()[0].database, None);
    }

    #[test]
    fn tabela_de_conexoes_nao_tem_coluna_de_senha() {
        let dir = tempfile::tempdir().unwrap();
        let database = Database::open(&dir.path().join("test.sqlite")).unwrap();
        let mut statement = database.conn.prepare("PRAGMA table_info(connections)").unwrap();
        let names: Vec<String> = statement
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .map(|name| name.unwrap())
            .collect();
        assert!(names.iter().any(|name| name == "password_stored"));
        assert!(names.iter().all(|name| {
            name == "password_stored" || !name.to_lowercase().contains("password")
        }));
    }

    #[test]
    fn historico_guarda_o_sql_e_nao_tem_coluna_de_senha() {
        let dir = tempfile::tempdir().unwrap();
        let database = Database::open(&dir.path().join("test.sqlite")).unwrap();
        let mut statement = database.conn.prepare("PRAGMA table_info(query_history)").unwrap();
        let names: Vec<String> = statement
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .map(|name| name.unwrap())
            .collect();
        assert!(names.iter().all(|name| !name.to_lowercase().contains("password")));
        database
            .insert_history(&NewHistory {
                id: "h1",
                connection_id: "c1",
                connection_name: "Local",
                engine: "postgres",
                database: None,
                sql: "select 1",
                status: "ok",
                row_count: Some(1),
                duration_ms: Some(4),
                error_message: None,
                created_at: "2026-12-08T12:00:00Z",
            })
            .unwrap();
        let rows = database.list_history(200).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].sql, "select 1");
        assert_eq!(rows[0].status, "ok");
        database.clear_history().unwrap();
        assert!(database.list_history(200).unwrap().is_empty());
    }

    #[test]
    fn favorito_e_script_nao_guardam_senha() {
        let dir = tempfile::tempdir().unwrap();
        let database = Database::open(&dir.path().join("test.sqlite")).unwrap();
        for table in ["favorites", "scripts"] {
            let mut statement = database
                .conn
                .prepare(&format!("PRAGMA table_info({table})"))
                .unwrap();
            let names: Vec<String> = statement
                .query_map([], |row| row.get::<_, String>(1))
                .unwrap()
                .map(|name| name.unwrap())
                .collect();
            assert!(names.iter().all(|name| !name.to_lowercase().contains("password")));
        }
        database
            .conn
            .execute(
                "INSERT INTO connections (
                    id, group_id, name, engine, host, port, database_name, schema_name,
                    service_name, sid, connection_mode, username, ssl_mode, auth_mode,
                    encrypt, trust_server_certificate, read_only, connect_timeout_secs,
                    statement_timeout_secs, password_stored, created_at, updated_at
                 ) VALUES (
                    'c1', NULL, 'Local', 'postgres', 'localhost', 5432, 'app', 'public',
                    NULL, NULL, NULL, 'app', 'disable', NULL,
                    0, 0, 0, 15, 30, 0, '2026-12-08T12:00:00Z', '2026-12-08T12:00:00Z'
                 )",
                [],
            )
            .unwrap();
        database
            .set_favorite("c1", "2026-12-08T12:00:00Z", true)
            .unwrap();
        assert_eq!(database.list_favorites().unwrap(), vec!["c1".to_string()]);
        database.set_favorite("c1", "2026-12-08T12:00:00Z", false).unwrap();
        assert!(database.list_favorites().unwrap().is_empty());

        let script = ScriptEntry {
            id: "s1".to_string(),
            name: "Pedidos".to_string(),
            engine: Engine::Postgres,
            connection_id: Some("c1".to_string()),
            database: None,
            sql: "select 1".to_string(),
            favorite: false,
            file_path: None,
            group_id: None,
            created_at: "2026-12-08T12:00:00Z".to_string(),
            updated_at: "2026-12-08T12:00:00Z".to_string(),
        };
        let script = database.save_script(script).unwrap();
        assert!(database.set_script_favorite("s1", true).unwrap());
        let again = ScriptEntry {
            name: "Pedidos do dia".to_string(),
            sql: "select 2".to_string(),
            updated_at: "2026-12-08T12:05:00Z".to_string(),
            ..script
        };
        database.save_script(again).unwrap();
        let rows = database.list_scripts(200).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].name, "Pedidos do dia");
        assert_eq!(rows[0].sql, "select 2");
        assert!(rows[0].favorite);
        assert!(database.set_script_favorite("s1", false).unwrap());
        assert!(!database.list_scripts(200).unwrap()[0].favorite);
        assert!(!database.set_script_favorite("ausente", true).unwrap());
        assert!(database.delete_script("s1").unwrap());
        assert!(database.list_scripts(200).unwrap().is_empty());
    }

    #[test]
    fn guarda_novidades_e_conexoes_do_agente() {
        let dir = tempfile::tempdir().unwrap();
        let database = Database::open(&dir.path().join("test.sqlite")).unwrap();
        let saved = database
            .save_settings(&crate::models::UpdateSettingsRequest {
                theme: None,
                connect_timeout_secs: None,
                statement_timeout_secs: None,
                sidebar_width: None,
                news_seen_version: Some("0.1.4".to_string()),
                mcp_connection_ids: Some(vec!["c1".to_string(), "c1".to_string(), "c2".to_string()]),
            })
            .unwrap();
        assert_eq!(saved.news_seen_version.as_deref(), Some("0.1.4"));
        assert_eq!(saved.mcp_connection_ids, vec!["c1".to_string(), "c2".to_string()]);

        let again = database
            .save_settings(&crate::models::UpdateSettingsRequest {
                theme: Some(crate::models::ThemePreference::Dark),
                connect_timeout_secs: None,
                statement_timeout_secs: None,
                sidebar_width: None,
                news_seen_version: None,
                mcp_connection_ids: None,
            })
            .unwrap();
        assert_eq!(again.news_seen_version.as_deref(), Some("0.1.4"));
        assert_eq!(again.mcp_connection_ids, vec!["c1".to_string(), "c2".to_string()]);

        let error = database
            .save_settings(&crate::models::UpdateSettingsRequest {
                theme: None,
                connect_timeout_secs: None,
                statement_timeout_secs: None,
                sidebar_width: None,
                news_seen_version: None,
                mcp_connection_ids: Some(vec!["id com espaço".to_string()]),
            })
            .unwrap_err();
        assert!(error.to_string().contains("Identificador"));
    }

    #[test]
    fn grupo_de_favoritos_organiza_a_consulta_e_pode_ser_apagado() {
        let dir = tempfile::tempdir().unwrap();
        let database = Database::open(&dir.path().join("grupos.sqlite")).unwrap();
        let oracle = database.create_script_group("Oracle", "2026-12-10T12:00:00Z").unwrap();
        let sql = database.create_script_group("SQL", "2026-12-10T12:01:00Z").unwrap();
        assert!(database.create_script_group("oracle", "2026-12-10T12:02:00Z").is_err());
        let script = database.save_script(ScriptEntry {
            id: "s1".into(),
            name: "Notas".into(),
            engine: Engine::Oracle,
            connection_id: None,
            database: None,
            sql: "select 1".into(),
            favorite: true,
            file_path: Some("C:/outras/notas.sql".into()),
            group_id: Some(oracle.id.clone()),
            created_at: "2026-12-10T12:03:00Z".into(),
            updated_at: "2026-12-10T12:03:00Z".into(),
        }).unwrap();
        assert_eq!(script.group_id.as_deref(), Some(oracle.id.as_str()));
        assert_eq!(script.file_path.as_deref(), Some("C:/outras/notas.sql"));
        assert!(database.set_script_group("s1", Some(&sql.id)).unwrap());
        assert_eq!(database.list_scripts(20).unwrap()[0].group_id.as_deref(), Some(sql.id.as_str()));
        assert!(database.rename_script_group(&sql.id, "SQL Server").unwrap());
        assert_eq!(database.list_script_groups().unwrap()[1].name, "SQL Server");
        assert!(database.delete_script_group(&sql.id).unwrap());
        assert!(database.list_scripts(20).unwrap()[0].group_id.is_none());
        assert_eq!(database.list_script_groups().unwrap().len(), 1);
    }
}
