use chrono::SecondsFormat;
use uuid::Uuid;
use zeroize::Zeroize;

use crate::db::{ConnectionRecord, Database, GroupRecord};
use crate::error::AppError;
use crate::models::{
    Engine, OracleConnectionMode, SaveConnectionRequest, SqlServerAuthMode, SslMode,
};
use crate::secrets::{SecretStore, ZeroizeOnDrop};

struct Normalized {
    group_id: Option<String>,
    name: String,
    engine: Engine,
    host: String,
    port: u16,
    database_name: Option<String>,
    schema_name: Option<String>,
    service_name: Option<String>,
    sid: Option<String>,
    connection_mode: Option<OracleConnectionMode>,
    username: String,
    ssl_mode: Option<SslMode>,
    auth_mode: Option<SqlServerAuthMode>,
    encrypt: bool,
    trust_server_certificate: bool,
    read_only: bool,
    connect_timeout_secs: u32,
    statement_timeout_secs: u32,
}

enum PasswordAction {
    Keep,
    Clear,
    Set(ZeroizeOnDrop),
}

pub struct PreparedSession {
    pub connect_timeout_secs: u32,
    secret: ZeroizeOnDrop,
    engine: Engine,
    host: String,
    port: u16,
    database: String,
    username: String,
    ssl_mode: String,
    statement_timeout_secs: u32,
    read_only: bool,
    schema_name: String,
    service_name: String,
    sid: String,
    connection_mode: String,
    auth_mode: String,
    encrypt: bool,
    trust_server_certificate: bool,
}

impl PreparedSession {
    pub fn into_params(self, connection_id: Option<&str>) -> serde_json::Value {
        let timeouts = serde_json::json!({
            "connectTimeoutMs": u64::from(self.connect_timeout_secs) * 1000,
            "statementTimeoutMs": u64::from(self.statement_timeout_secs) * 1000,
            "readOnly": self.read_only,
        });
        let password = self.secret.expose();
        let config = match self.engine {
            Engine::Postgres | Engine::Mysql => serde_json::json!({
                "host": self.host,
                "port": self.port,
                "database": self.database,
                "username": self.username,
                "password": password,
                "sslMode": self.ssl_mode,
                "connectTimeoutMs": timeouts["connectTimeoutMs"],
                "statementTimeoutMs": timeouts["statementTimeoutMs"],
                "readOnly": self.read_only,
            }),
            Engine::Oracle => serde_json::json!({
                "host": self.host,
                "port": self.port,
                "username": self.username,
                "password": password,
                "connectionMode": if self.connection_mode.is_empty() { "service" } else { self.connection_mode.as_str() },
                "serviceName": self.service_name,
                "sid": self.sid,
                "schema": self.schema_name,
                "connectTimeoutMs": timeouts["connectTimeoutMs"],
                "statementTimeoutMs": timeouts["statementTimeoutMs"],
                "readOnly": self.read_only,
            }),
            Engine::SqlServer => serde_json::json!({
                "host": self.host,
                "port": self.port,
                "database": self.database,
                "username": self.username,
                "password": password,
                "authMode": if self.auth_mode.is_empty() { "sql" } else { self.auth_mode.as_str() },
                "encrypt": self.encrypt,
                "trustServerCertificate": self.trust_server_certificate,
                "connectTimeoutMs": timeouts["connectTimeoutMs"],
                "statementTimeoutMs": timeouts["statementTimeoutMs"],
                "readOnly": self.read_only,
            }),
        };
        let mut payload = serde_json::json!({
            "engine": self.engine.as_str(),
            "config": config,
        });
        if let Some(id) = connection_id {
            payload["connectionId"] = serde_json::Value::String(id.to_string());
        }
        payload
    }
}

pub fn create_group(db: &Database, name: &str) -> Result<GroupRecord, AppError> {
    let name = normalize_group_name(name)?;
    if group_name_taken(db, &name, None)? {
        return Err(AppError::message("Já existe um grupo com esse nome."));
    }
    let now = timestamp();
    let group = GroupRecord {
        id: Uuid::new_v4().to_string(),
        name,
        sort_order: db.next_group_order()?,
        created_at: now.clone(),
        updated_at: now,
    };
    db.insert_group(&group)?;
    Ok(group)
}

pub fn rename_group(db: &Database, id: &str, name: &str) -> Result<GroupRecord, AppError> {
    let name = normalize_group_name(name)?;
    if !db.group_exists(id)? {
        return Err(AppError::message("Grupo não encontrado."));
    }
    if group_name_taken(db, &name, Some(id))? {
        return Err(AppError::message("Já existe um grupo com esse nome."));
    }
    let now = timestamp();
    if !db.rename_group(id, &name, &now)? {
        return Err(AppError::message("Grupo não encontrado."));
    }
    Ok(db
        .list_groups()?
        .into_iter()
        .find(|group| group.id == id)
        .ok_or_else(|| AppError::message("Grupo não encontrado."))?)
}

pub fn delete_group(db: &Database, id: &str) -> Result<(), AppError> {
    if !db.delete_group(id)? {
        return Err(AppError::message("Grupo não encontrado."));
    }
    Ok(())
}

pub fn duplicate_connection(
    db: &Database,
    secrets: &dyn SecretStore,
    id: &str,
) -> Result<ConnectionRecord, AppError> {
    let existing = db
        .get_connection(id)?
        .ok_or_else(|| AppError::message("Conexão não encontrada."))?;
    let new_id = Uuid::new_v4().to_string();
    let secret = if existing.password_stored {
        match secrets.load(&existing.id)? {
            Some(value) => Some(ZeroizeOnDrop::new(value)),
            None => {
                return Err(AppError::message(
                    "A senha original não está no cofre. Edite a conexão antes de duplicar.",
                ))
            }
        }
    } else {
        None
    };

    let now = timestamp();
    let copy = ConnectionRecord {
        id: new_id.clone(),
        name: duplicate_name(&existing.name),
        password_stored: secret.is_some(),
        created_at: now.clone(),
        updated_at: now,
        ..existing
    };
    if let Some(secret) = &secret {
        secrets.store(&new_id, secret.expose())?;
    }
    if let Err(error) = db.insert_connection(&copy) {
        let _ = secrets.remove(&new_id);
        return Err(error);
    }
    Ok(copy)
}

pub fn delete_connection(db: &Database, secrets: &dyn SecretStore, id: &str) -> Result<(), AppError> {
    if db.get_connection(id)?.is_none() {
        return Err(AppError::message("Conexão não encontrada."));
    }
    secrets.remove(id)?;
    if !db.delete_connection(id)? {
        return Err(AppError::message("Conexão não encontrada."));
    }
    Ok(())
}

pub fn prepare_test(
    secrets: &dyn SecretStore,
    input: SaveConnectionRequest,
) -> Result<PreparedSession, AppError> {
    let use_stored = input.use_stored_password;
    let id = blank_to_none(input.id.clone());
    let typed = input.password.clone();
    let normalized = normalize(input)?;
    let secret = password_for_test(secrets, id.as_deref(), use_stored, typed)?;
    Ok(prepared_from_normalized(normalized, secret))
}

pub fn prepare_connect(
    secrets: &dyn SecretStore,
    record: &ConnectionRecord,
    typed: Option<String>,
) -> Result<PreparedSession, AppError> {
    let engine = Engine::parse(&record.engine)?;
    match engine {
        Engine::Postgres => {
            if record.database_name.as_ref().is_none_or(|value| value.trim().is_empty()) {
                return Err(AppError::message("Informe o database do PostgreSQL."));
            }
            if record.username.trim().is_empty() {
                return Err(AppError::message("Informe o usuário."));
            }
        }
        Engine::Mysql => {
            if record.username.trim().is_empty() {
                return Err(AppError::message("Informe o usuário."));
            }
        }
        Engine::Oracle => {
            if record.username.trim().is_empty() {
                return Err(AppError::message("Informe o usuário."));
            }
            let mode = record.connection_mode.as_deref().unwrap_or("service");
            if mode == "sid" {
                if record.sid.as_ref().is_none_or(|value| value.trim().is_empty()) {
                    return Err(AppError::message("Informe o SID."));
                }
            } else if record.service_name.as_ref().is_none_or(|value| value.trim().is_empty()) {
                return Err(AppError::message("Informe o service name."));
            }
        }
        Engine::SqlServer => {
            let windows = record.auth_mode.as_deref() == Some("windows");
            if windows && !is_windows_account(&record.username) {
                return Err(AppError::message(WINDOWS_ACCOUNT));
            }
            if !windows && record.username.trim().is_empty() {
                return Err(AppError::message("Informe o usuário."));
            }
        }
    }
    let secret = password_for_connect(secrets, record, typed)?;
    let port = u16::try_from(record.port).map_err(|_| AppError::message("Porta inválida."))?;
    Ok(PreparedSession {
        connect_timeout_secs: u32::try_from(record.connect_timeout_secs).unwrap_or(15),
        secret,
        engine,
        host: record.host.clone(),
        port,
        database: record.database_name.clone().unwrap_or_default(),
        username: record.username.clone(),
        ssl_mode: record.ssl_mode.clone().unwrap_or_else(|| {
            if engine == Engine::Mysql { "verify-full" } else { "disable" }.to_string()
        }),
        statement_timeout_secs: u32::try_from(record.statement_timeout_secs).unwrap_or(30),
        read_only: record.read_only,
        schema_name: record.schema_name.clone().unwrap_or_default(),
        service_name: record.service_name.clone().unwrap_or_default(),
        sid: record.sid.clone().unwrap_or_default(),
        connection_mode: record.connection_mode.clone().unwrap_or_default(),
        auth_mode: record.auth_mode.clone().unwrap_or_else(|| "sql".to_string()),
        encrypt: record.encrypt,
        trust_server_certificate: record.trust_server_certificate,
    })
}

fn prepared_from_normalized(normalized: Normalized, secret: ZeroizeOnDrop) -> PreparedSession {
    PreparedSession {
        connect_timeout_secs: normalized.connect_timeout_secs,
        secret,
        engine: normalized.engine,
        host: normalized.host,
        port: normalized.port,
        database: normalized.database_name.unwrap_or_default(),
        username: normalized.username,
        ssl_mode: normalized
            .ssl_mode
            .map(|mode| mode.as_str().to_string())
            .unwrap_or_else(|| "disable".to_string()),
        statement_timeout_secs: normalized.statement_timeout_secs,
        read_only: normalized.read_only,
        schema_name: normalized.schema_name.unwrap_or_default(),
        service_name: normalized.service_name.unwrap_or_default(),
        sid: normalized.sid.unwrap_or_default(),
        connection_mode: normalized
            .connection_mode
            .map(|mode| mode.as_str().to_string())
            .unwrap_or_default(),
        auth_mode: normalized
            .auth_mode
            .map(|mode| mode.as_str().to_string())
            .unwrap_or_else(|| "sql".to_string()),
        encrypt: normalized.encrypt,
        trust_server_certificate: normalized.trust_server_certificate,
    }
}

fn password_for_test(
    secrets: &dyn SecretStore,
    id: Option<&str>,
    use_stored: bool,
    typed: Option<String>,
) -> Result<ZeroizeOnDrop, AppError> {
    if let Some(value) = nonempty(typed) {
        return Ok(ZeroizeOnDrop::new(value));
    }
    if use_stored {
        let Some(id) = id else {
            return Err(AppError::message("Não há senha salva para testar."));
        };
        return load_secret(secrets, id);
    }
    Ok(ZeroizeOnDrop::new(String::new()))
}

fn password_for_connect(
    secrets: &dyn SecretStore,
    record: &ConnectionRecord,
    typed: Option<String>,
) -> Result<ZeroizeOnDrop, AppError> {
    if let Some(value) = nonempty(typed) {
        return Ok(ZeroizeOnDrop::new(value));
    }
    if record.password_stored {
        return load_secret(secrets, &record.id);
    }
    Err(AppError::message("Informe a senha para conectar."))
}

fn load_secret(secrets: &dyn SecretStore, id: &str) -> Result<ZeroizeOnDrop, AppError> {
    match secrets.load(id)? {
        Some(value) => Ok(ZeroizeOnDrop::new(value)),
        None => Err(AppError::message(
            "A senha não está no cofre do Windows. Informe a senha novamente.",
        )),
    }
}

const WINDOWS_ACCOUNT: &str = "Na autenticação Windows, informe a conta como DOMINIO\\usuario. Ela pode ser diferente da conta logada neste computador.";

fn is_windows_account(username: &str) -> bool {
    let value = username.trim();
    if let Some((domain, user)) = value.split_once('\\').or_else(|| value.split_once('/')) {
        let domain = domain.trim();
        let user = user.trim();
        return !domain.is_empty()
            && !user.is_empty()
            && !user.contains('\\')
            && !user.contains('/')
            && !user.contains('@');
    }
    if let Some((user, domain)) = value.rsplit_once('@') {
        let user = user.trim();
        let domain = domain.trim();
        return !user.is_empty() && !domain.is_empty() && !user.contains('@');
    }
    false
}

fn nonempty(value: Option<String>) -> Option<String> {
    value.and_then(|text| if text.is_empty() { None } else { Some(text) })
}

pub fn save_connection(
    db: &Database,
    secrets: &dyn SecretStore,
    input: SaveConnectionRequest,
) -> Result<ConnectionRecord, AppError> {
    let id_hint = blank_to_none(input.id.clone());
    let password = input.password.clone();
    let clear_password = input.clear_password;
    let normalized = normalize(input)?;
    if let Some(group_id) = &normalized.group_id {
        if !db.group_exists(group_id)? {
            return Err(AppError::message("Grupo não encontrado."));
        }
    }
    let action = password_action(clear_password, password);

    if let Some(id) = id_hint {
        update_existing(db, secrets, id, normalized, action)
    } else {
        insert_new(db, secrets, normalized, action)
    }
}

fn insert_new(
    db: &Database,
    secrets: &dyn SecretStore,
    normalized: Normalized,
    action: PasswordAction,
) -> Result<ConnectionRecord, AppError> {
    let id = Uuid::new_v4().to_string();
    let stored = apply_password(secrets, &id, false, action)?;
    let record = record_from_normalized(&id, &timestamp(), normalized, stored);
    if let Err(error) = db.insert_connection(&record) {
        let _ = secrets.remove(&id);
        return Err(error);
    }
    Ok(record)
}

fn update_existing(
    db: &Database,
    secrets: &dyn SecretStore,
    id: String,
    normalized: Normalized,
    action: PasswordAction,
) -> Result<ConnectionRecord, AppError> {
    let existing = db
        .get_connection(&id)?
        .ok_or_else(|| AppError::message("Conexão não encontrada."))?;
    let previous = if existing.password_stored {
        secrets.load(&id)?.map(ZeroizeOnDrop::new)
    } else {
        None
    };
    let changed = !matches!(action, PasswordAction::Keep);
    let stored = match apply_password(secrets, &id, existing.password_stored, action) {
        Ok(stored) => stored,
        Err(error) => {
            restore_secret(secrets, &id, previous)?;
            return Err(error);
        }
    };
    let record = record_from_normalized(&id, &existing.created_at, normalized, stored);
    match db.update_connection(&record) {
        Ok(true) => Ok(record),
        Ok(false) => {
            if changed {
                restore_secret(secrets, &id, previous)?;
            }
            Err(AppError::message("Conexão não encontrada."))
        }
        Err(error) => {
            if changed {
                restore_secret(secrets, &id, previous)?;
            }
            Err(error)
        }
    }
}

fn restore_secret(
    secrets: &dyn SecretStore,
    id: &str,
    previous: Option<ZeroizeOnDrop>,
) -> Result<(), AppError> {
    match previous {
        Some(secret) => secrets.store(id, secret.expose()),
        None => secrets.remove(id),
    }
}

fn apply_password(
    secrets: &dyn SecretStore,
    id: &str,
    previous_stored: bool,
    action: PasswordAction,
) -> Result<bool, AppError> {
    match action {
        PasswordAction::Keep => Ok(previous_stored),
        PasswordAction::Clear => {
            secrets.remove(id)?;
            Ok(false)
        }
        PasswordAction::Set(secret) => {
            secrets.store(id, secret.expose())?;
            Ok(true)
        }
    }
}

fn record_from_normalized(
    id: &str,
    created_at: &str,
    normalized: Normalized,
    password_stored: bool,
) -> ConnectionRecord {
    let now = timestamp();
    ConnectionRecord {
        id: id.to_string(),
        group_id: normalized.group_id,
        name: normalized.name,
        engine: normalized.engine.as_str().to_string(),
        host: normalized.host,
        port: i64::from(normalized.port),
        database_name: normalized.database_name,
        schema_name: normalized.schema_name,
        service_name: normalized.service_name,
        sid: normalized.sid,
        connection_mode: normalized.connection_mode.map(|mode| mode.as_str().to_string()),
        username: normalized.username,
        ssl_mode: normalized.ssl_mode.map(|mode| mode.as_str().to_string()),
        auth_mode: normalized.auth_mode.map(|mode| mode.as_str().to_string()),
        encrypt: normalized.encrypt,
        trust_server_certificate: normalized.trust_server_certificate,
        read_only: normalized.read_only,
        connect_timeout_secs: i64::from(normalized.connect_timeout_secs),
        statement_timeout_secs: i64::from(normalized.statement_timeout_secs),
        password_stored,
        created_at: created_at.to_string(),
        updated_at: now,
    }
}

fn password_action(clear: bool, password: Option<String>) -> PasswordAction {
    let mut typed = nonempty(password);
    if clear {
        if let Some(value) = typed.as_mut() {
            value.zeroize();
        }
        return PasswordAction::Clear;
    }
    if let Some(value) = typed {
        return PasswordAction::Set(ZeroizeOnDrop::new(value));
    }
    PasswordAction::Keep
}

fn normalize(input: SaveConnectionRequest) -> Result<Normalized, AppError> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::message("Informe o nome da conexão."));
    }
    if name.chars().count() > 120 {
        return Err(AppError::message("O nome pode ter no máximo 120 caracteres."));
    }
    let host = input.host.trim();
    if host.is_empty() {
        return Err(AppError::message("Informe o host."));
    }
    if host.chars().count() > 255 {
        return Err(AppError::message("O host pode ter no máximo 255 caracteres."));
    }
    if !(1..=65535).contains(&input.port) {
        return Err(AppError::message("A porta precisa estar entre 1 e 65535."));
    }
    if !(1..=120).contains(&input.connect_timeout_secs) {
        return Err(AppError::message(
            "O timeout de conexão precisa estar entre 1 e 120 segundos.",
        ));
    }
    if !(1..=3600).contains(&input.statement_timeout_secs) {
        return Err(AppError::message(
            "O timeout de comando precisa estar entre 1 e 3600 segundos.",
        ));
    }

    let username = input.username.trim().to_string();
    if username.chars().count() > 128 {
        return Err(AppError::message("O usuário pode ter no máximo 128 caracteres."));
    }
    let database_name = optional_limited(input.database_name, "O database", 128)?;
    let schema_name = optional_limited(input.schema_name, "O schema", 128)?;
    let service_name = optional_limited(input.service_name, "O service name", 128)?;
    let sid = optional_limited(input.sid, "O SID", 128)?;

    match input.engine {
        Engine::Postgres => {
            if database_name.is_none() {
                return Err(AppError::message("Informe o database do PostgreSQL."));
            }
            if username.is_empty() {
                return Err(AppError::message("Informe o usuário."));
            }
        }
        Engine::Mysql => {
            if username.is_empty() {
                return Err(AppError::message("Informe o usuário."));
            }
        }
        Engine::Oracle => {
            if username.is_empty() {
                return Err(AppError::message("Informe o usuário."));
            }
            let mode = input.connection_mode.unwrap_or(OracleConnectionMode::Service);
            match mode {
                OracleConnectionMode::Service if service_name.is_none() => {
                    return Err(AppError::message("Informe o service name."));
                }
                OracleConnectionMode::Sid if sid.is_none() => {
                    return Err(AppError::message("Informe o SID."));
                }
                _ => {}
            }
        }
        Engine::SqlServer => {
            let auth = input.auth_mode.unwrap_or(SqlServerAuthMode::Sql);
            if auth == SqlServerAuthMode::Windows && !is_windows_account(&username) {
                return Err(AppError::message(WINDOWS_ACCOUNT));
            }
            if auth == SqlServerAuthMode::Sql && username.is_empty() {
                return Err(AppError::message("Informe o usuário."));
            }
        }
    }

    Ok(Normalized {
        group_id: blank_to_none(input.group_id),
        name: name.to_string(),
        engine: input.engine,
        host: host.to_string(),
        port: u16::try_from(input.port).expect("porta já validada"),
        database_name,
        schema_name,
        service_name,
        sid,
        connection_mode: if input.engine == Engine::Oracle {
            Some(input.connection_mode.unwrap_or(OracleConnectionMode::Service))
        } else {
            input.connection_mode
        },
        username,
        ssl_mode: input.ssl_mode.or(match input.engine {
            Engine::Postgres => Some(SslMode::Disable),
            Engine::Mysql => Some(SslMode::VerifyFull),
            _ => None,
        }),
        auth_mode: input.auth_mode.or(if input.engine == Engine::SqlServer {
            Some(SqlServerAuthMode::Sql)
        } else {
            None
        }),
        encrypt: input.encrypt,
        trust_server_certificate: input.trust_server_certificate,
        read_only: input.read_only,
        connect_timeout_secs: input.connect_timeout_secs,
        statement_timeout_secs: input.statement_timeout_secs,
    })
}

fn optional_limited(value: Option<String>, label: &str, max: usize) -> Result<Option<String>, AppError> {
    let Some(text) = blank_to_none(value) else {
        return Ok(None);
    };
    if text.chars().count() > max {
        return Err(AppError::message(format!("{label} pode ter no máximo {max} caracteres.")));
    }
    Ok(Some(text))
}

fn blank_to_none(value: Option<String>) -> Option<String> {
    value.and_then(|text| {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

fn normalize_group_name(name: &str) -> Result<String, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::message("Informe o nome do grupo."));
    }
    if trimmed.chars().count() > 80 {
        return Err(AppError::message("O nome do grupo pode ter no máximo 80 caracteres."));
    }
    Ok(trimmed.to_string())
}

fn group_name_taken(db: &Database, name: &str, ignore: Option<&str>) -> Result<bool, AppError> {
    let target = name.to_lowercase();
    Ok(db.list_groups()?.into_iter().any(|group| {
        let ignored = ignore.is_some_and(|id| id == group.id);
        !ignored && group.name.to_lowercase() == target
    }))
}

fn duplicate_name(name: &str) -> String {
    const SUFFIX: &str = " (cópia)";
    let max_base = 120usize.saturating_sub(SUFFIX.chars().count());
    let base: String = name.chars().take(max_base).collect();
    format!("{base}{SUFFIX}")
}

fn timestamp() -> String {
    chrono::Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

#[cfg(test)]
mod tests {
    use super::{
        create_group, delete_connection, duplicate_connection, delete_group, prepare_connect,
        rename_group, save_connection,
    };
    use crate::db::Database;
    use crate::models::{Engine, OracleConnectionMode, SaveConnectionRequest, SqlServerAuthMode, SslMode};
    use crate::secrets::MemoryStore;

    const SECRET: &str = "s3cret-horse-battery";

    fn setup() -> (tempfile::TempDir, Database, MemoryStore) {
        let dir = tempfile::tempdir().unwrap();
        let database = Database::open(&dir.path().join("test.sqlite")).unwrap();
        (dir, database, MemoryStore::new())
    }

    fn postgres(name: &str) -> SaveConnectionRequest {
        SaveConnectionRequest {
            id: None,
            group_id: None,
            name: name.to_string(),
            engine: Engine::Postgres,
            host: "localhost".to_string(),
            port: 5432,
            database_name: Some("app".to_string()),
            schema_name: Some("public".to_string()),
            service_name: None,
            sid: None,
            connection_mode: None,
            username: "app".to_string(),
            ssl_mode: Some(SslMode::Disable),
            auth_mode: None,
            encrypt: false,
            trust_server_certificate: false,
            read_only: true,
            connect_timeout_secs: 15,
            statement_timeout_secs: 30,
            password: Some(SECRET.to_string()),
            clear_password: false,
            use_stored_password: false,
        }
    }

    #[test]
    fn salva_senha_no_cofre_e_nao_no_sqlite() {
        let (dir, db, secrets) = setup();
        let saved = save_connection(&db, &secrets, postgres("Produção")).unwrap();
        assert!(saved.password_stored);
        assert_eq!(secrets.get(&saved.id).as_deref(), Some(SECRET));

        let json = serde_json::to_string(&saved).unwrap();
        assert!(!json.contains(SECRET));
        assert!(serde_json::from_str::<serde_json::Value>(&json).unwrap().get("password").is_none());

        let file = std::fs::read(dir.path().join("test.sqlite")).unwrap();
        let haystack = String::from_utf8_lossy(&file);
        assert!(!haystack.contains(SECRET));
    }

    #[test]
    fn atualizar_sem_senha_preserva_o_cofre() {
        let (_dir, db, secrets) = setup();
        let saved = save_connection(&db, &secrets, postgres("Local")).unwrap();
        let mut update = postgres("Local renomeado");
        update.id = Some(saved.id.clone());
        update.password = None;
        let updated = save_connection(&db, &secrets, update).unwrap();
        assert_eq!(updated.name, "Local renomeado");
        assert!(updated.password_stored);
        assert_eq!(updated.created_at, saved.created_at);
        assert_eq!(secrets.get(&saved.id).as_deref(), Some(SECRET));
    }

    #[test]
    fn limpar_senha_remove_do_cofre() {
        let (_dir, db, secrets) = setup();
        let saved = save_connection(&db, &secrets, postgres("Local")).unwrap();
        let mut update = postgres("Local");
        update.id = Some(saved.id.clone());
        update.password = None;
        update.clear_password = true;
        let updated = save_connection(&db, &secrets, update).unwrap();
        assert!(!updated.password_stored);
        assert!(secrets.get(&saved.id).is_none());
    }

    #[test]
    fn postgres_sem_database_nao_grava() {
        let (_dir, db, secrets) = setup();
        let mut input = postgres("Quebrada");
        input.database_name = None;
        input.password = Some(SECRET.to_string());
        assert!(save_connection(&db, &secrets, input).is_err());
        assert!(db.list_connections().unwrap().is_empty());
        assert!(secrets.get("qualquer").is_none());
    }

    #[test]
    fn mysql_salva_sem_database_e_prepara_tls_e_senha_do_cofre() {
        let (_dir, db, secrets) = setup();
        let mut input = postgres("MySQL local");
        input.engine = Engine::Mysql;
        input.port = 3306;
        input.database_name = None;
        input.schema_name = None;
        input.ssl_mode = None;
        let saved = save_connection(&db, &secrets, input).unwrap();
        assert_eq!(saved.engine, "mysql");
        assert_eq!(saved.ssl_mode.as_deref(), Some("verify-full"));
        assert!(saved.password_stored);
        assert!(!serde_json::to_string(&saved).unwrap().contains(SECRET));
        let params = prepare_connect(&secrets, &saved, None).unwrap().into_params(Some(&saved.id));
        assert_eq!(params["engine"], "mysql");
        assert_eq!(params["config"]["port"], 3306);
        assert_eq!(params["config"]["database"], "");
        assert_eq!(params["config"]["sslMode"], "verify-full");
        assert_eq!(params["config"]["password"], SECRET);
    }

    #[test]
    fn oracle_pode_ser_cadastrado_sem_driver() {
        let (_dir, db, secrets) = setup();
        let mut input = postgres("ERP");
        input.engine = Engine::Oracle;
        input.port = 1521;
        input.database_name = None;
        input.service_name = Some("FREEPDB1".to_string());
        input.connection_mode = Some(OracleConnectionMode::Service);
        let saved = save_connection(&db, &secrets, input).unwrap();
        assert_eq!(saved.engine, "oracle");
        assert!(saved.password_stored);
        assert_eq!(secrets.get(&saved.id).as_deref(), Some(SECRET));
    }

    #[test]
    fn autenticacao_windows_guarda_a_senha_do_ntlm() {
        let (_dir, db, secrets) = setup();
        let mut input = postgres("Corp");
        input.engine = Engine::SqlServer;
        input.port = 1433;
        input.auth_mode = Some(SqlServerAuthMode::Windows);
        input.username = "CORP\\maria".to_string();
        input.password = Some(SECRET.to_string());
        let saved = save_connection(&db, &secrets, input).unwrap();
        assert!(saved.password_stored);
        assert_eq!(secrets.get(&saved.id).as_deref(), Some(SECRET));

        let mut other = postgres("Outra");
        other.engine = Engine::SqlServer;
        other.port = 1433;
        other.auth_mode = Some(SqlServerAuthMode::Windows);
        other.username = "joao@corp.local".to_string();
        other.password = Some(SECRET.to_string());
        let upn = save_connection(&db, &secrets, other).unwrap();
        assert_eq!(upn.username, "joao@corp.local");
        assert_eq!(upn.auth_mode.as_deref(), Some("windows"));
    }

    #[test]
    fn duplicar_copia_o_segredo_para_outro_id() {
        let (_dir, db, secrets) = setup();
        let saved = save_connection(&db, &secrets, postgres("Origem")).unwrap();
        let copy = duplicate_connection(&db, &secrets, &saved.id).unwrap();
        assert_ne!(copy.id, saved.id);
        assert_eq!(copy.name, "Origem (cópia)");
        assert!(copy.password_stored);
        assert_eq!(secrets.get(&copy.id).as_deref(), Some(SECRET));
        assert_eq!(secrets.get(&saved.id).as_deref(), Some(SECRET));
    }

    #[test]
    fn excluir_remove_linha_e_segredo() {
        let (_dir, db, secrets) = setup();
        let saved = save_connection(&db, &secrets, postgres("Temp")).unwrap();
        delete_connection(&db, &secrets, &saved.id).unwrap();
        assert!(db.get_connection(&saved.id).unwrap().is_none());
        assert!(secrets.get(&saved.id).is_none());
    }

    #[test]
    fn grupos_rejeitam_nome_repetido_e_ao_excluir_soltam_as_conexoes() {
        let (_dir, db, secrets) = setup();
        let group = create_group(&db, " Financeiro ").unwrap();
        assert!(create_group(&db, "financeiro").is_err());
        let mut input = postgres("Caixa");
        input.group_id = Some(group.id.clone());
        let saved = save_connection(&db, &secrets, input).unwrap();
        assert_eq!(saved.group_id.as_deref(), Some(group.id.as_str()));
        delete_group(&db, &group.id).unwrap();
        let reread = db.get_connection(&saved.id).unwrap().unwrap();
        assert!(reread.group_id.is_none());
        rename_group(&db, &group.id, "Outro").unwrap_err();
    }
}
