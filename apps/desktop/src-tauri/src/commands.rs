use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::connection_service::{self, PreparedSession};
use crate::mcp_config::{self, InstallMcpResult, McpClientStatus};
use crate::db::{ConnectionRecord, GroupRecord};
use crate::driver_host::DriverHost;
use crate::error::AppError;
use crate::models::{
    AppPaths, AppSettings, AssistantConversation, AssistantConversationSummary, AssistantSnippet,
    CancelSqlRequest, Catalog, ConnectRequest, DatabaseCatalogRequest, Engine, ExecuteSqlRequest, FetchPageRequest,
    FavoriteRequest, HistoryEntry, QueryPage, SaveConnectionRequest, SaveScriptRequest, ScriptEntry,
    SaveAssistantConversationRequest, SaveAssistantSnippetRequest, TableColumnsRequest, TestConnectionResult,
    UpdateSettingsRequest,
};
use crate::AppState;

fn lock_db(db: &Arc<std::sync::Mutex<crate::db::Database>>) -> Result<std::sync::MutexGuard<'_, crate::db::Database>, AppError> {
    db.lock()
        .map_err(|_| AppError::message("O banco local está ocupado."))
}

async fn block<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| AppError::message("Falha interna ao executar a operação."))?
}

fn parse_test_result(value: Value) -> Result<TestConnectionResult, AppError> {
    let server_version = value
        .get("serverVersion")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if server_version.is_empty() {
        return Err(AppError::message("O banco não informou a versão."));
    }
    let latency_ms = value.get("latencyMs").and_then(Value::as_u64).unwrap_or(0);
    Ok(TestConnectionResult {
        server_version,
        latency_ms,
    })
}

fn run_session(host: &DriverHost, method: &str, prepared: PreparedSession, connection_id: Option<&str>) -> Result<TestConnectionResult, AppError> {
    let timeout = Duration::from_secs(u64::from(prepared.connect_timeout_secs) + 10);
    let params = prepared.into_params(connection_id);
    let value = host.call(method, params, timeout)?;
    parse_test_result(value)
}

#[tauri::command]
pub async fn list_groups(state: State<'_, AppState>) -> Result<Vec<GroupRecord>, AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.list_groups()).await
}

#[tauri::command]
pub async fn create_group(state: State<'_, AppState>, name: String) -> Result<GroupRecord, AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let guard = lock_db(&db)?;
        connection_service::create_group(&guard, &name)
    })
    .await
}

#[tauri::command]
pub async fn rename_group(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> Result<GroupRecord, AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let guard = lock_db(&db)?;
        connection_service::rename_group(&guard, &id, &name)
    })
    .await
}

#[tauri::command]
pub async fn delete_group(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let guard = lock_db(&db)?;
        connection_service::delete_group(&guard, &id)
    })
    .await
}

#[tauri::command]
pub async fn list_connections(state: State<'_, AppState>) -> Result<Vec<ConnectionRecord>, AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.list_connections()).await
}

#[tauri::command]
pub async fn save_connection(
    state: State<'_, AppState>,
    input: SaveConnectionRequest,
) -> Result<ConnectionRecord, AppError> {
    let db = Arc::clone(&state.db);
    let secrets = Arc::clone(&state.secrets);
    block(move || {
        let guard = lock_db(&db)?;
        connection_service::save_connection(&guard, secrets.as_ref(), input)
    })
    .await
}

#[tauri::command]
pub async fn delete_connection(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    let secrets = Arc::clone(&state.secrets);
    let host = Arc::clone(&state.host);
    block(move || {
        let engine = {
            let guard = lock_db(&db)?;
            guard.get_connection(&id)?.map(|record| record.engine)
        };
        if let Some(engine) = engine {
            if host.is_running() {
                let _ = host.call(
                    "disconnect",
                    serde_json::json!({ "engine": engine, "connectionId": id }),
                    Duration::from_secs(8),
                );
            }
        }
        let guard = lock_db(&db)?;
        connection_service::delete_connection(&guard, secrets.as_ref(), &id)
    })
    .await
}

#[tauri::command]
pub async fn duplicate_connection(
    state: State<'_, AppState>,
    id: String,
) -> Result<ConnectionRecord, AppError> {
    let db = Arc::clone(&state.db);
    let secrets = Arc::clone(&state.secrets);
    block(move || {
        let guard = lock_db(&db)?;
        connection_service::duplicate_connection(&guard, secrets.as_ref(), &id)
    })
    .await
}

#[tauri::command]
pub async fn test_connection(
    state: State<'_, AppState>,
    input: SaveConnectionRequest,
) -> Result<TestConnectionResult, AppError> {
    let secrets = Arc::clone(&state.secrets);
    let host = Arc::clone(&state.host);
    block(move || {
        let prepared = connection_service::prepare_test(secrets.as_ref(), input)?;
        run_session(host.as_ref(), "testConnection", prepared, None)
    })
    .await
}

#[tauri::command]
pub async fn connect_connection(
    state: State<'_, AppState>,
    request: ConnectRequest,
) -> Result<TestConnectionResult, AppError> {
    let db = Arc::clone(&state.db);
    let secrets = Arc::clone(&state.secrets);
    let host = Arc::clone(&state.host);
    block(move || {
        let record = {
            let guard = lock_db(&db)?;
            guard
                .get_connection(&request.id)?
                .ok_or_else(|| AppError::message("Conexão não encontrada."))?
        };
        let id = record.id.clone();
        let prepared = connection_service::prepare_connect(secrets.as_ref(), &record, request.password)?;
        run_session(host.as_ref(), "connect", prepared, Some(&id))
    })
    .await
}

#[tauri::command]
pub async fn disconnect_connection(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    let host = Arc::clone(&state.host);
    block(move || {
        let record = {
            let guard = lock_db(&db)?;
            guard
                .get_connection(&id)?
                .ok_or_else(|| AppError::message("Conexão não encontrada."))?
        };
        if !host.is_running() {
            return Ok(());
        }
        host.call(
            "disconnect",
            serde_json::json!({ "engine": record.engine, "connectionId": record.id }),
            Duration::from_secs(8),
        )?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn active_sessions(state: State<'_, AppState>) -> Result<Vec<String>, AppError> {
    let host = Arc::clone(&state.host);
    block(move || {
        if !host.is_running() {
            return Ok(Vec::new());
        }
        match host.call("listSessions", serde_json::json!({}), Duration::from_secs(5)) {
            Ok(value) => Ok(value
                .get("connectionIds")
                .and_then(Value::as_array)
                .map(|ids| {
                    ids.iter()
                        .filter_map(|id| id.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default()),
            Err(error) => {
                tracing::warn!(%error, "falha ao listar sessões");
                Err(error)
            }
        }
    })
    .await
}

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.load_settings()).await
}

#[tauri::command]
pub async fn update_settings(
    state: State<'_, AppState>,
    input: UpdateSettingsRequest,
) -> Result<AppSettings, AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.save_settings(&input)).await
}

#[tauri::command]
pub fn app_paths(app: AppHandle) -> Result<AppPaths, AppError> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::message("Não foi possível localizar a pasta de dados."))?;
    let log_dir = data_dir.join("logs");
    Ok(AppPaths {
        data_dir: data_dir.display().to_string(),
        log_dir: log_dir.display().to_string(),
    })
}

#[tauri::command]
pub fn install_mcp(app: AppHandle, state: State<'_, AppState>, client: String) -> Result<InstallMcpResult, AppError> {
    let client = client.trim().to_ascii_lowercase();
    let (command, args) = state.host.mcp_launch()?;
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::message("Não foi possível localizar a pasta de dados."))?;
    let path = mcp_config::config_path(&client)?;
    let existing = if path.is_file() {
        std::fs::read_to_string(&path).map_err(|_| AppError::message("Não foi possível ler a configuração do agente."))?
    } else {
        String::new()
    };
    let next = mcp_config::merge_config(&existing, &client, &command, &args, &data_dir.display().to_string())?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| AppError::message("Não foi possível criar a pasta de configuração do agente."))?;
    }
    std::fs::write(&path, next).map_err(|_| AppError::message("Não foi possível gravar a configuração do agente."))?;
    Ok(InstallMcpResult {
        path: path.display().to_string(),
    })
}

#[tauri::command]
pub fn mcp_clients() -> Result<Vec<McpClientStatus>, AppError> {
    ["cursor", "vscode", "claude", "windsurf"]
        .into_iter()
        .map(|client| {
            let path = mcp_config::config_path(client)?;
            let installed = path.is_file()
                && std::fs::read_to_string(&path)
                    .is_ok_and(|text| mcp_config::client_status(client, &text));
            Ok(McpClientStatus {
                client: client.to_string(),
                installed,
                path: path.display().to_string(),
            })
        })
        .collect()
}

#[tauri::command]
pub fn remove_mcp(client: String) -> Result<InstallMcpResult, AppError> {
    let client = client.trim().to_ascii_lowercase();
    let path = mcp_config::config_path(&client)?;
    let existing = std::fs::read_to_string(&path).map_err(|_| AppError::message("O GideonDB não está nesse agente."))?;
    let next = mcp_config::remove_config(&existing, &client)?;
    std::fs::write(&path, next).map_err(|_| AppError::message("Não foi possível gravar a configuração do agente."))?;
    Ok(InstallMcpResult {
        path: path.display().to_string(),
    })
}

fn sql_server_database<'a>(
    engine: &str,
    database: Option<&'a str>,
) -> Result<Option<&'a str>, AppError> {
    if engine != Engine::SqlServer.as_str() {
        return Ok(None);
    }
    let database = database.map(str::trim).filter(|name| !name.is_empty());
    if database.is_some_and(|name| name.chars().count() > 128) {
        return Err(AppError::message("Nome de banco inválido."));
    }
    Ok(database)
}

fn remember_history(
    db: &Arc<std::sync::Mutex<crate::db::Database>>,
    record: &ConnectionRecord,
    sql: &str,
    database: Option<&str>,
    status: &str,
    row_count: Option<i64>,
    duration_ms: Option<i64>,
    error_message: Option<&str>,
) {
    let id = uuid::Uuid::new_v4().to_string();
    let created_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let saved = lock_db(db).and_then(|guard| {
        guard.insert_history(&crate::db::NewHistory {
            id: &id,
            connection_id: &record.id,
            connection_name: &record.name,
            engine: &record.engine,
            database,
            sql,
            status,
            row_count,
            duration_ms,
            error_message,
            created_at: &created_at,
        })
    });
    if let Err(error) = saved {
        tracing::warn!(%error, "histórico não foi gravado");
    }
}

fn load_connection(db: &Arc<std::sync::Mutex<crate::db::Database>>, id: &str) -> Result<ConnectionRecord, AppError> {
    lock_db(db)?
        .get_connection(id)?
        .ok_or_else(|| AppError::message("Conexão não encontrada."))
}

fn session_dropped(message: &str) -> bool {
    let text = message.to_lowercase();
    text.contains("conexão caiu")
        || text.contains("abra a sessão")
        || text.contains("não está aberta")
        || text.contains("host de drivers encerrou")
        || text.contains("ora-03113")
        || text.contains("ora-03114")
        || text.contains("ora-03135")
        || text.contains("ora-02396")
        || text.contains("njs-500")
        || text.contains("njs-501")
        || text.contains("njs-521")
}

#[tauri::command]
pub async fn execute_sql(state: State<'_, AppState>, input: ExecuteSqlRequest) -> Result<QueryPage, AppError> {
    let db = Arc::clone(&state.db);
    let host = Arc::clone(&state.host);
    let secrets = Arc::clone(&state.secrets);
    block(move || {
        let record = load_connection(&db, &input.connection_id)?;
        if input.query_id.trim().is_empty() {
            return Err(AppError::message("Identificador da consulta ausente."));
        }
        if input.sql.trim().is_empty() {
            return Err(AppError::message("Escreva uma instrução SQL."));
        }
        if input.sql.chars().count() > 100_000 {
            return Err(AppError::message("A instrução passa de 100 mil caracteres."));
        }
        let database = sql_server_database(&record.engine, input.database.as_deref())?;
        let page_size = input.page_size.clamp(1, 1000);
        let started = std::time::Instant::now();
        let mut payload = serde_json::json!({
            "engine": record.engine,
            "connectionId": record.id,
            "queryId": input.query_id,
            "sql": input.sql,
            "pageSize": page_size,
        });
        if let Some(database) = database {
            payload["database"] = serde_json::Value::String(database.to_string());
        }
        let mut result = host.call_wait("executeQuery", payload.clone());
        if let Err(error) = &result {
            if session_dropped(&error.to_string()) {
                let prepared = connection_service::prepare_connect(secrets.as_ref(), &record, None)?;
                run_session(host.as_ref(), "connect", prepared, Some(&record.id))?;
                result = host.call_wait("executeQuery", payload);
            }
        }
        match result {
            Ok(value) => {
                let page: QueryPage = serde_json::from_value(value)?;
                remember_history(
                    &db,
                    &record,
                    &input.sql,
                    database,
                    "ok",
                    page.done.then_some(page.row_count.unwrap_or(page.fetched)),
                    Some(page.duration_ms),
                    None,
                );
                Ok(page)
            }
            Err(error) => {
                let message = error.to_string();
                let status = if message == "Consulta cancelada." { "cancelled" } else { "error" };
                let elapsed = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
                remember_history(
                    &db, &record, &input.sql, database, status, None, Some(elapsed), Some(&message),
                );
                Err(error)
            }
        }
    })
    .await
}

#[tauri::command]
pub async fn fetch_page(state: State<'_, AppState>, input: FetchPageRequest) -> Result<QueryPage, AppError> {
    let db = Arc::clone(&state.db);
    let host = Arc::clone(&state.host);
    block(move || {
        let record = load_connection(&db, &input.connection_id)?;
        if input.offset < 0 {
            return Err(AppError::message("Página inválida."));
        }
        let value = host.call_wait(
            "fetchPage",
            serde_json::json!({
                "engine": record.engine,
                "connectionId": record.id,
                "queryId": input.query_id,
                "offset": input.offset,
            }),
        )?;
        Ok(serde_json::from_value(value)?)
    })
    .await
}

#[tauri::command]
pub async fn cancel_sql(state: State<'_, AppState>, input: CancelSqlRequest) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    let host = Arc::clone(&state.host);
    block(move || {
        let record = load_connection(&db, &input.connection_id)?;
        host.call(
            "cancelQuery",
            serde_json::json!({
                "engine": record.engine,
                "connectionId": record.id,
                "queryId": input.query_id,
            }),
            Duration::from_secs(8),
        )?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn list_catalog(state: State<'_, AppState>, id: String) -> Result<Catalog, AppError> {
    let db = Arc::clone(&state.db);
    let host = Arc::clone(&state.host);
    block(move || {
        let record = load_connection(&db, &id)?;
        let timeout = Duration::from_secs(u64::try_from(record.statement_timeout_secs).unwrap_or(30).max(1) + 15);
        let value = host.call(
            "listCatalog",
            serde_json::json!({
                "engine": record.engine,
                "connectionId": record.id,
            }),
            timeout,
        )?;
        Ok(serde_json::from_value(value)?)
    })
    .await
}

#[tauri::command]
pub async fn list_database_catalog(
    state: State<'_, AppState>,
    request: DatabaseCatalogRequest,
) -> Result<Catalog, AppError> {
    let db = Arc::clone(&state.db);
    let host = Arc::clone(&state.host);
    block(move || {
        let record = load_connection(&db, &request.id)?;
        if record.engine != "sqlserver" {
            return Err(AppError::message("Só o SQL Server lista outros bancos da instância."));
        }
        let timeout = Duration::from_secs(u64::try_from(record.statement_timeout_secs).unwrap_or(30).max(1) + 15);
        let value = host.call(
            "listDatabaseCatalog",
            serde_json::json!({
                "engine": record.engine,
                "connectionId": record.id,
                "database": request.database,
            }),
            timeout,
        )?;
        Ok(serde_json::from_value(value)?)
    })
    .await
}

#[tauri::command]
pub async fn list_table_columns(
    state: State<'_, AppState>,
    request: TableColumnsRequest,
) -> Result<Vec<String>, AppError> {
    let db = Arc::clone(&state.db);
    let host = Arc::clone(&state.host);
    block(move || {
        let record = load_connection(&db, &request.id)?;
        let timeout = Duration::from_secs(u64::try_from(record.statement_timeout_secs).unwrap_or(30).max(1) + 15);
        let value = host.call(
            "listTableColumns",
            serde_json::json!({
                "engine": record.engine,
                "connectionId": record.id,
                "database": request.database,
                "schema": request.schema,
                "table": request.table,
            }),
            timeout,
        )?;
        Ok(serde_json::from_value(value)?)
    })
    .await
}

#[tauri::command]
pub async fn list_history(state: State<'_, AppState>) -> Result<Vec<HistoryEntry>, AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.list_history(200)).await
}

#[tauri::command]
pub async fn clear_history(state: State<'_, AppState>) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.clear_history()).await
}

#[tauri::command]
pub async fn list_assistant_conversations(state: State<'_, AppState>) -> Result<Vec<AssistantConversationSummary>, AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.list_assistant_conversations(200)).await
}

#[tauri::command]
pub async fn get_assistant_conversation(state: State<'_, AppState>, id: String) -> Result<Option<AssistantConversation>, AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.get_assistant_conversation(id.trim())).await
}

#[tauri::command]
pub async fn save_assistant_conversation(
    state: State<'_, AppState>,
    input: SaveAssistantConversationRequest,
) -> Result<AssistantConversationSummary, AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let title = input.title.trim();
        if title.is_empty() {
            return Err(AppError::message("Informe um título para a conversa."));
        }
        if title.chars().count() > 160 {
            return Err(AppError::message("O título da conversa pode ter no máximo 160 caracteres."));
        }
        if input.messages.is_empty() || input.messages.len() > 100 {
            return Err(AppError::message("A conversa precisa ter entre 1 e 100 mensagens."));
        }
        for message in &input.messages {
            if !matches!(message.role.as_str(), "user" | "assistant" | "tool") {
                return Err(AppError::message("A conversa contém uma mensagem inválida."));
            }
            if message.content.trim().is_empty() || message.content.chars().count() > 100_000 {
                return Err(AppError::message("Uma mensagem da conversa está vazia ou grande demais."));
            }
        }
        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        lock_db(&db)?.save_assistant_conversation(&id, title, &input.messages, input.temporary)
    })
    .await
}

#[tauri::command]
pub async fn delete_assistant_conversation(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.delete_assistant_conversation(id.trim())).await
}

#[tauri::command]
pub async fn list_assistant_snippets(state: State<'_, AppState>) -> Result<Vec<AssistantSnippet>, AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.list_assistant_snippets(200)).await
}

#[tauri::command]
pub async fn save_assistant_snippet(
    state: State<'_, AppState>,
    input: SaveAssistantSnippetRequest,
) -> Result<AssistantSnippet, AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let title = input.title.trim();
        let content = input.content.trim();
        if title.is_empty() || title.chars().count() > 160 {
            return Err(AppError::message("O título do trecho é obrigatório e pode ter no máximo 160 caracteres."));
        }
        if content.is_empty() || content.chars().count() > 100_000 {
            return Err(AppError::message("O trecho está vazio ou grande demais."));
        }
        let conversation_id = input
            .conversation_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let guard = lock_db(&db)?;
        if let Some(id) = conversation_id {
            if guard.get_assistant_conversation(id)?.is_none() {
                return Err(AppError::message("A conversa vinculada ao trecho não foi encontrada."));
            }
        }
        guard.save_assistant_snippet(&uuid::Uuid::new_v4().to_string(), title, content, conversation_id)
    })
    .await
}

#[tauri::command]
pub async fn delete_assistant_snippet(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.delete_assistant_snippet(id.trim())).await
}

#[tauri::command]
pub async fn list_favorites(state: State<'_, AppState>) -> Result<Vec<String>, AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.list_favorites()).await
}

#[tauri::command]
pub async fn set_favorite(state: State<'_, AppState>, request: FavoriteRequest) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let guard = lock_db(&db)?;
        if guard.get_connection(&request.connection_id)?.is_none() {
            return Err(AppError::message("Conexão não encontrada."));
        }
        let created_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        guard.set_favorite(&request.connection_id, &created_at, request.favorite)
    })
    .await
}

#[tauri::command]
pub async fn list_scripts(state: State<'_, AppState>) -> Result<Vec<ScriptEntry>, AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.list_scripts(200)).await
}

#[tauri::command]
pub async fn save_script(state: State<'_, AppState>, input: SaveScriptRequest) -> Result<ScriptEntry, AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(AppError::message("Informe o nome do script."));
        }
        if name.chars().count() > 120 {
            return Err(AppError::message("O nome pode ter no máximo 120 caracteres."));
        }
        if input.sql.trim().is_empty() {
            return Err(AppError::message("Escreva o script antes de salvar."));
        }
        if input.sql.chars().count() > 100_000 {
            return Err(AppError::message("O script passa de 100 mil caracteres."));
        }
        let database = sql_server_database(input.engine.as_str(), input.database.as_deref())?;
        let connection_id = input.connection_id.as_deref().map(str::trim).filter(|value| !value.is_empty());
        let guard = lock_db(&db)?;
        if let Some(id) = connection_id {
            if guard.get_connection(id)?.is_none() {
                return Err(AppError::message("Conexão não encontrada."));
            }
        }
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let file_path = input.file_path.as_deref().map(str::trim).filter(|value| !value.is_empty());
        if let Some(path) = file_path {
            let target = std::path::Path::new(path);
            let extension = target.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
            if !target.is_absolute() || extension != "sql" {
                return Err(AppError::message("A pasta da consulta precisa apontar para um arquivo .sql."));
            }
        }
        let group_id = input.group_id.as_deref().map(str::trim).filter(|value| !value.is_empty());
        if let Some(group_id) = group_id {
            if !guard.list_script_groups()?.iter().any(|group| group.id == group_id) {
                return Err(AppError::message("Grupo não encontrado."));
            }
        }
        guard.save_script(ScriptEntry {
            id,
            name: name.to_string(),
            engine: input.engine,
            connection_id: connection_id.map(ToOwned::to_owned),
            database: database.map(ToOwned::to_owned),
            sql: input.sql,
            favorite: input.favorite_on_save,
            file_path: file_path.map(ToOwned::to_owned),
            group_id: group_id.map(ToOwned::to_owned),
            created_at: now.clone(),
            updated_at: now,
        })
    })
    .await
}

#[tauri::command]
pub async fn set_script_favorite(state: State<'_, AppState>, id: String, favorite: bool) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let updated = lock_db(&db)?.set_script_favorite(&id, favorite)?;
        if !updated {
            return Err(AppError::message("Script não encontrado."));
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn delete_script(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let removed = lock_db(&db)?.delete_script(&id)?;
        if !removed {
            return Err(AppError::message("Script não encontrado."));
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn write_export_file(path: String, contents_base64: String) -> Result<(), AppError> {
    use std::path::Path;

    let target = Path::new(path.trim());
    if !target.is_absolute() || target.file_name().is_none() {
        return Err(AppError::message("Escolha um arquivo nessa pasta."));
    }
    let extension = target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "xlsx" | "csv" | "json" | "md" | "xml") {
        return Err(AppError::message("Salve como CSV, Excel, JSON, Markdown ou XML."));
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            return Err(AppError::message("A pasta escolhida não existe."));
        }
    }
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, contents_base64.trim())
        .map_err(|_| AppError::message("Não foi possível gravar o arquivo."))?;
    std::fs::write(target, bytes)?;
    Ok(())
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedSqlFile {
    pub name: String,
    pub sql: String,
    pub path: String,
}

#[tauri::command]
pub fn read_sql_file(path: String) -> Result<OpenedSqlFile, AppError> {
    let target = std::path::Path::new(path.trim());
    if !target.is_absolute() || target.file_name().is_none() {
        return Err(AppError::message("Escolha um arquivo SQL."));
    }
    let extension = target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if extension != "sql" {
        return Err(AppError::message("Escolha um arquivo com extensão .sql."));
    }
    let metadata = std::fs::metadata(target).map_err(|_| AppError::message("Não foi possível abrir o arquivo SQL."))?;
    if !metadata.is_file() {
        return Err(AppError::message("Escolha um arquivo SQL."));
    }
    if metadata.len() > 1_048_576 {
        return Err(AppError::message("O arquivo SQL passa de 1 MB."));
    }
    let bytes = std::fs::read(target).map_err(|_| AppError::message("Não foi possível ler o arquivo SQL."))?;
    let name = target
        .file_stem()
        .map(|value| value.to_string_lossy().trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "Consulta".to_string());
    Ok(OpenedSqlFile {
        name,
        path: target.display().to_string(),
        sql: decode_sql_text(&bytes)?,
    })
}

fn sql_file_name(name: &str) -> Result<String, AppError> {
    let trimmed = name.trim();
    let without_extension = trimmed.strip_suffix(".sql").or_else(|| trimmed.strip_suffix(".SQL")).unwrap_or(trimmed);
    let cleaned: String = without_extension
        .chars()
        .map(|ch| if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control() { '_' } else { ch })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim();
    if cleaned.is_empty() {
        return Err(AppError::message("Informe o nome do script."));
    }
    Ok(format!("{cleaned}.sql"))
}

#[tauri::command]
pub fn write_sql_file(directory: String, file_name: String, sql: String) -> Result<String, AppError> {
    let folder = std::path::Path::new(directory.trim());
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(AppError::message("Escolha uma pasta que exista."));
    }
    if sql.chars().count() > 100_000 {
        return Err(AppError::message("O script passa de 100 mil caracteres."));
    }
    let target = folder.join(sql_file_name(&file_name)?);
    std::fs::write(&target, sql.as_bytes()).map_err(|_| AppError::message("Não foi possível gravar o arquivo SQL."))?;
    Ok(target.display().to_string())
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlFileEntry {
    pub name: String,
    pub path: String,
}

#[tauri::command]
pub fn list_sql_files(directory: String) -> Result<Vec<SqlFileEntry>, AppError> {
    let folder = std::path::Path::new(directory.trim());
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(AppError::message("Escolha uma pasta que exista."));
    }
    let mut files = Vec::new();
    let entries = std::fs::read_dir(folder).map_err(|_| AppError::message("Não foi possível ler a pasta."))?;
    for entry in entries {
        let entry = entry.map_err(|_| AppError::message("Não foi possível ler a pasta."))?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
        if extension != "sql" {
            continue;
        }
        let name = path
            .file_stem()
            .map(|value| value.to_string_lossy().trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "Consulta".to_string());
        files.push(SqlFileEntry { name, path: path.display().to_string() });
        if files.len() == 200 {
            break;
        }
    }
    files.sort_by(|left, right| left.name.to_lowercase().cmp(&right.name.to_lowercase()));
    Ok(files)
}

#[tauri::command]
pub async fn list_script_groups(state: State<'_, AppState>) -> Result<Vec<crate::models::ScriptGroup>, AppError> {
    let db = Arc::clone(&state.db);
    block(move || lock_db(&db)?.list_script_groups()).await
}

#[tauri::command]
pub async fn create_script_group(state: State<'_, AppState>, name: String) -> Result<crate::models::ScriptGroup, AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        lock_db(&db)?.create_script_group(&name, &now)
    })
    .await
}

#[tauri::command]
pub async fn rename_script_group(state: State<'_, AppState>, id: String, name: String) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let updated = lock_db(&db)?.rename_script_group(&id, &name)?;
        if !updated {
            return Err(AppError::message("Grupo não encontrado."));
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn delete_script_group(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let removed = lock_db(&db)?.delete_script_group(&id)?;
        if !removed {
            return Err(AppError::message("Grupo não encontrado."));
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn set_script_group(state: State<'_, AppState>, id: String, group_id: Option<String>) -> Result<(), AppError> {
    let db = Arc::clone(&state.db);
    block(move || {
        let group = group_id.as_deref().map(str::trim).filter(|value| !value.is_empty());
        let updated = lock_db(&db)?.set_script_group(&id, group)?;
        if !updated {
            return Err(AppError::message("Script não encontrado."));
        }
        Ok(())
    })
    .await
}

fn decode_sql_text(bytes: &[u8]) -> Result<String, AppError> {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return utf8_sql(&bytes[3..]);
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return utf16_sql(&bytes[2..], true);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return utf16_sql(&bytes[2..], false);
    }
    utf8_sql(bytes)
}

fn utf8_sql(bytes: &[u8]) -> Result<String, AppError> {
    String::from_utf8(bytes.to_vec()).map_err(|_| AppError::message("O arquivo SQL não está em texto UTF-8."))
}

fn utf16_sql(bytes: &[u8], little_endian: bool) -> Result<String, AppError> {
    if bytes.len() % 2 != 0 {
        return Err(AppError::message("O arquivo SQL não está em texto válido."));
    }
    let units = bytes
        .chunks_exact(2)
        .map(|pair| if little_endian { u16::from_le_bytes([pair[0], pair[1]]) } else { u16::from_be_bytes([pair[0], pair[1]]) })
        .collect::<Vec<_>>();
    String::from_utf16(&units).map_err(|_| AppError::message("O arquivo SQL não está em texto válido."))
}

#[tauri::command]
pub async fn ping_driver_host(state: State<'_, AppState>) -> Result<bool, AppError> {
    let host = Arc::clone(&state.host);
    block(move || {
        host.call("ping", serde_json::json!({}), Duration::from_secs(10))?;
        Ok(true)
    })
    .await
}

const ASSISTANT_TIMEOUT: Duration = Duration::from_secs(180);

#[tauri::command]
pub async fn assistant_run(app: AppHandle, state: State<'_, AppState>, request: Value) -> Result<Value, AppError> {
    let assistant = Arc::clone(&state.assistant);
    let license = Arc::clone(&state.assistant_license);
    block(move || {
        license.ensure_enabled()?;
        assistant.run(request, ASSISTANT_TIMEOUT, move |event| {
            let _ = app.emit("gideon-assistant-event", event);
        })
    }).await
}

#[tauri::command]
pub async fn assistant_cancel(state: State<'_, AppState>, request_id: String) -> Result<Value, AppError> {
    let assistant = Arc::clone(&state.assistant);
    block(move || assistant.cancel(request_id)).await
}

#[tauri::command]
pub async fn assistant_status(state: State<'_, AppState>) -> Result<Value, AppError> {
    let assistant = Arc::clone(&state.assistant);
    block(move || assistant.status()).await
}

#[tauri::command]
pub async fn assistant_auth_status(state: State<'_, AppState>) -> Result<Value, AppError> {
    let assistant = Arc::clone(&state.assistant);
    let license = Arc::clone(&state.assistant_license);
    block(move || {
        license.ensure_enabled()?;
        assistant.auth_status()
    }).await
}

#[tauri::command]
pub async fn assistant_license_status(state: State<'_, AppState>) -> Result<Value, AppError> {
    let license = Arc::clone(&state.assistant_license);
    block(move || {
        serde_json::to_value(license.status())
            .map_err(|_| AppError::message("Não foi possível verificar a licença local da assistente."))
    }).await
}

#[cfg(test)]
mod tests {
    use super::{list_sql_files, read_sql_file, session_dropped, sql_server_database, write_export_file, write_sql_file};

    #[test]
    fn queda_de_sessao_pode_ser_restaurada_na_execucao() {
        assert!(session_dropped("A conexão caiu. Conecte novamente."));
        assert!(session_dropped("Abra a sessão antes de executar."));
        assert!(session_dropped("A sessão Oracle não está aberta."));
        assert!(session_dropped("O host de drivers encerrou. Conecte-se novamente."));
        assert!(session_dropped("ORA-03113: end-of-file on communication channel"));
        assert!(!session_dropped("Consulta cancelada."));
        assert!(!session_dropped("relação pedidos não existe"));
        assert!(!session_dropped("A consulta excedeu o tempo limite."));
    }

    #[test]
    fn exportacao_grava_os_cinco_formatos_em_arquivo_local() {
        let directory = tempfile::tempdir().unwrap();
        for extension in ["csv", "xlsx", "json", "md", "xml"] {
            let path = directory.path().join(format!("resultado.{extension}"));
            write_export_file(path.to_str().unwrap().to_string(), "ZGFkb3M=".into()).unwrap();
            assert_eq!(std::fs::read(path).unwrap(), b"dados");
        }
        let unsupported = directory.path().join("resultado.txt");
        assert!(write_export_file(unsupported.to_str().unwrap().to_string(), "ZGFkb3M=".into()).is_err());
        assert!(!unsupported.exists());
    }

    #[test]
    fn abre_arquivo_sql_de_outra_pasta() {
        let directory = tempfile::tempdir().unwrap();
        let folder = directory.path().join("outra").join("consultas");
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("pedidos.sql");
        std::fs::write(&path, b"\xEF\xBB\xBFselect 1;").unwrap();
        let opened = read_sql_file(path.to_str().unwrap().to_string()).unwrap();
        assert_eq!(opened.name, "pedidos");
        assert_eq!(opened.sql, "select 1;");
        assert_eq!(opened.path, path.display().to_string());
        let text = directory.path().join("notas.txt");
        std::fs::write(&text, b"select 1").unwrap();
        assert!(read_sql_file(text.to_str().unwrap().to_string()).is_err());
        assert!(read_sql_file("pedidos.sql".into()).is_err());
        let written = write_sql_file(folder.display().to_string(), "Notas".into(), "select 1".into()).unwrap();
        assert!(written.ends_with("Notas.sql"));
        assert_eq!(std::fs::read_to_string(&written).unwrap(), "select 1");
        assert!(write_sql_file(folder.display().to_string(), " ".into(), "select 1".into()).is_err());
        assert!(write_sql_file("relativo".into(), "Notas".into(), "select 1".into()).is_err());
        let listed = list_sql_files(folder.display().to_string()).unwrap();
        assert!(listed.iter().any(|file| file.name == "pedidos"));
        assert!(listed.iter().any(|file| file.name == "Notas"));
        assert!(list_sql_files("relativo".into()).is_err());
    }

    #[test]
    fn contexto_de_banco_e_opcional_e_exclusivo_do_sql_server() {
        assert_eq!(sql_server_database("postgres", Some("app")).unwrap(), None);
        assert_eq!(sql_server_database("oracle", Some("APP")).unwrap(), None);
        assert_eq!(sql_server_database("sqlserver", None).unwrap(), None);
        assert_eq!(sql_server_database("sqlserver", Some("  ")).unwrap(), None);
        assert_eq!(
            sql_server_database("sqlserver", Some(" Vendas 2026 ")).unwrap(),
            Some("Vendas 2026")
        );
        assert!(sql_server_database("sqlserver", Some(&"a".repeat(129))).is_err());
    }
}
