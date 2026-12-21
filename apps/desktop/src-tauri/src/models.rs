use serde::{Deserialize, Serialize};

use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Postgres,
    Oracle,
    SqlServer,
    Mysql,
}

impl Engine {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Postgres => "postgres",
            Self::Oracle => "oracle",
            Self::SqlServer => "sqlserver",
            Self::Mysql => "mysql",
        }
    }

    pub fn parse(value: &str) -> Result<Self, AppError> {
        match value {
            "postgres" => Ok(Self::Postgres),
            "oracle" => Ok(Self::Oracle),
            "sqlserver" => Ok(Self::SqlServer),
            "mysql" => Ok(Self::Mysql),
            _ => Err(AppError::message("Banco desconhecido.")),
        }
    }

    pub fn is_live(self) -> bool {
        matches!(self, Self::Postgres | Self::Oracle | Self::SqlServer | Self::Mysql)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SslMode {
    Disable,
    Require,
    VerifyFull,
}

impl SslMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Disable => "disable",
            Self::Require => "require",
            Self::VerifyFull => "verify-full",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OracleConnectionMode {
    Service,
    Sid,
}

impl OracleConnectionMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Service => "service",
            Self::Sid => "sid",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SqlServerAuthMode {
    Sql,
    Windows,
}

impl SqlServerAuthMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sql => "sql",
            Self::Windows => "windows",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemePreference {
    System,
    Dark,
    Light,
}

impl ThemePreference {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Dark => "dark",
            Self::Light => "light",
        }
    }
}

fn default_connect_timeout() -> u32 {
    15
}

fn default_statement_timeout() -> u32 {
    30
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveConnectionRequest {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub group_id: Option<String>,
    pub name: String,
    pub engine: Engine,
    pub host: String,
    pub port: u32,
    #[serde(default)]
    pub database_name: Option<String>,
    #[serde(default)]
    pub schema_name: Option<String>,
    #[serde(default)]
    pub service_name: Option<String>,
    #[serde(default)]
    pub sid: Option<String>,
    #[serde(default)]
    pub connection_mode: Option<OracleConnectionMode>,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub ssl_mode: Option<SslMode>,
    #[serde(default)]
    pub auth_mode: Option<SqlServerAuthMode>,
    #[serde(default)]
    pub encrypt: bool,
    #[serde(default)]
    pub trust_server_certificate: bool,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default = "default_connect_timeout")]
    pub connect_timeout_secs: u32,
    #[serde(default = "default_statement_timeout")]
    pub statement_timeout_secs: u32,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub clear_password: bool,
    #[serde(default)]
    pub use_stored_password: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRequest {
    pub id: String,
    #[serde(default)]
    pub password: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme: ThemePreference,
    pub connect_timeout_secs: u32,
    pub statement_timeout_secs: u32,
    pub sidebar_width: u32,
    pub news_seen_version: Option<String>,
    pub mcp_connection_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSettingsRequest {
    #[serde(default)]
    pub theme: Option<ThemePreference>,
    #[serde(default)]
    pub connect_timeout_secs: Option<u32>,
    #[serde(default)]
    pub statement_timeout_secs: Option<u32>,
    #[serde(default)]
    pub sidebar_width: Option<u32>,
    #[serde(default)]
    pub news_seen_version: Option<String>,
    #[serde(default)]
    pub mcp_connection_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    pub data_dir: String,
    pub log_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantConversationSummary {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub message_count: i64,
    pub temporary: bool,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantConversation {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub message_count: i64,
    pub temporary: bool,
    pub expires_at: Option<String>,
    pub messages: Vec<AssistantMessageRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMessageRecord {
    pub id: Option<String>,
    pub role: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAssistantConversationRequest {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    pub messages: Vec<AssistantMessageRecord>,
    #[serde(default)]
    pub temporary: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantSnippet {
    pub id: String,
    pub title: String,
    pub content: String,
    pub conversation_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAssistantSnippetRequest {
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub conversation_id: Option<String>,
}

fn default_page_size() -> u32 {
    200
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryColumn {
    pub name: String,
    pub data_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryPage {
    pub query_id: String,
    pub columns: Vec<QueryColumn>,
    pub rows: Vec<Vec<Option<String>>>,
    pub row_count: Option<i64>,
    pub fetched: i64,
    pub page_size: i64,
    pub offset: i64,
    pub truncated: bool,
    pub done: bool,
    pub duration_ms: i64,
    pub command: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteSqlRequest {
    pub connection_id: String,
    pub query_id: String,
    pub sql: String,
    #[serde(default = "default_page_size")]
    pub page_size: u32,
    #[serde(default)]
    pub database: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchPageRequest {
    pub connection_id: String,
    pub query_id: String,
    pub offset: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseCatalogRequest {
    pub id: String,
    pub database: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableColumnsRequest {
    pub id: String,
    pub database: Option<String>,
    pub schema: String,
    pub table: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelSqlRequest {
    pub connection_id: String,
    pub query_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogSchema {
    pub name: String,
    pub system: bool,
    pub tables: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogDatabase {
    pub name: String,
    pub system: bool,
    pub schemas: Vec<CatalogSchema>,
    pub loaded: bool,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub schemas: Vec<CatalogSchema>,
    pub truncated: bool,
    #[serde(default)]
    pub databases: Vec<CatalogDatabase>,
    #[serde(default)]
    pub current_database: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptEntry {
    pub id: String,
    pub name: String,
    pub engine: Engine,
    pub connection_id: Option<String>,
    pub database: Option<String>,
    pub sql: String,
    pub favorite: bool,
    pub file_path: Option<String>,
    pub group_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptGroup {
    pub id: String,
    pub name: String,
    pub sort_order: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveScriptRequest {
    pub id: Option<String>,
    pub name: String,
    pub engine: Engine,
    pub connection_id: Option<String>,
    pub database: Option<String>,
    pub sql: String,
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default)]
    pub group_id: Option<String>,
    #[serde(default)]
    pub favorite_on_save: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteRequest {
    pub connection_id: String,
    pub favorite: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub connection_id: Option<String>,
    pub connection_name: String,
    pub engine: Engine,
    pub database: Option<String>,
    pub sql: String,
    pub status: String,
    pub row_count: Option<i64>,
    pub duration_ms: Option<i64>,
    pub error_message: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestConnectionResult {
    pub server_version: String,
    pub latency_ms: u64,
}

#[cfg(test)]
mod tests {
    use super::{Engine, SaveConnectionRequest, SaveScriptRequest, SslMode};

    #[test]
    fn contrato_de_salvar_script_aceita_contexto_opcional() {
        let legacy: SaveScriptRequest = serde_json::from_str(
            r#"{"name":"Pedidos","engine":"sqlserver","sql":"select 1"}"#,
        )
        .unwrap();
        assert_eq!(legacy.database, None);
        assert!(!legacy.favorite_on_save);

        let input: SaveScriptRequest = serde_json::from_str(
            r#"{"name":"Pedidos","engine":"sqlserver","sql":"select 1","database":"Vendas","favoriteOnSave":true}"#,
        )
        .unwrap();
        assert_eq!(input.database.as_deref(), Some("Vendas"));
        assert!(input.favorite_on_save);
    }

    #[test]
    fn nomes_serde_dos_bancos_e_do_ssl() {
        assert_eq!(
            serde_json::to_string(&Engine::SqlServer).unwrap(),
            "\"sqlserver\""
        );
        assert_eq!(
            serde_json::to_string(&SslMode::VerifyFull).unwrap(),
            "\"verify-full\""
        );
        let input: SaveConnectionRequest = serde_json::from_str(
            r#"{"name":"Local","engine":"postgres","host":"localhost","port":5432,"useStoredPassword":true}"#,
        )
        .unwrap();
        assert!(input.use_stored_password);
        assert_eq!(input.username, "");
        assert_eq!(input.connect_timeout_secs, 15);
    }
}
