use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::error::AppError;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallMcpResult {
    pub path: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientStatus {
    pub client: String,
    pub installed: bool,
    pub path: String,
}

pub fn client_status(client: &str, text: &str) -> bool {
    if config_path_in(client, Path::new("."), Path::new(".")).is_err() {
        return false;
    }
    let Ok(root) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    server_map(&root, client).and_then(|servers| servers.get("gideondb")).is_some()
}

pub fn remove_config(existing: &str, client: &str) -> Result<String, AppError> {
    let _ = config_path_in(client, Path::new("."), Path::new("."))?;
    if existing.trim().is_empty() {
        return Err(AppError::message("O GideonDB não está nesse agente."));
    }
    let mut root: Value = serde_json::from_str(existing).map_err(|_| {
        AppError::message("A configuração do agente não é um JSON válido. Corrija o arquivo e tente de novo.")
    })?;
    let key = server_key(client);
    let Some(servers) = root.get_mut(key).and_then(Value::as_object_mut) else {
        return Err(AppError::message("O GideonDB não está nesse agente."));
    };
    if servers.remove("gideondb").is_none() {
        return Err(AppError::message("O GideonDB não está nesse agente."));
    }
    if servers.is_empty() {
        root.as_object_mut().expect("objeto").remove(key);
    }
    let text = serde_json::to_string_pretty(&root)
        .map_err(|_| AppError::message("Não foi possível montar a configuração do agente."))?;
    Ok(format!("{text}\n"))
}

fn server_key(client: &str) -> &'static str {
    if client == "vscode" { "servers" } else { "mcpServers" }
}

fn server_map<'a>(root: &'a Value, client: &str) -> Option<&'a serde_json::Map<String, Value>> {
    root.get(server_key(client)).and_then(Value::as_object)
}

pub fn config_path(client: &str) -> Result<PathBuf, AppError> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or_else(|| AppError::message("Não foi possível localizar a pasta do usuário."))?;
    let app_data = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join("AppData").join("Roaming"));
    config_path_in(client, &home, &app_data)
}

pub fn config_path_in(client: &str, home: &Path, app_data: &Path) -> Result<PathBuf, AppError> {
    match client {
        "cursor" => Ok(home.join(".cursor").join("mcp.json")),
        "vscode" => Ok(app_data.join("Code").join("User").join("mcp.json")),
        "claude" => Ok(app_data.join("Claude").join("claude_desktop_config.json")),
        "windsurf" => Ok(home.join(".codeium").join("windsurf").join("mcp_config.json")),
        _ => Err(AppError::message("Informe cursor, vscode, claude ou windsurf.")),
    }
}

pub fn merge_config(existing: &str, client: &str, command: &str, args: &[String], data_dir: &str) -> Result<String, AppError> {
    let _ = config_path_in(client, Path::new("."), Path::new("."))?;
    let mut root: Value = if existing.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(existing).map_err(|_| {
            AppError::message("A configuração do agente não é um JSON válido. Corrija o arquivo e tente de novo.")
        })?
    };
    if !root.is_object() {
        return Err(AppError::message("A configuração do agente precisa ser um objeto JSON."));
    }
    let key = server_key(client);
    let servers = root.as_object_mut().expect("objeto").entry(key).or_insert_with(|| json!({}));
    if !servers.is_object() {
        return Err(AppError::message("A lista de servidores do agente está em um formato inesperado."));
    }
    let mut entry = servers
        .get("gideondb")
        .cloned()
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    entry["command"] = json!(command);
    entry["args"] = json!(args);
    if client == "vscode" {
        entry["type"] = json!("stdio");
    }
    let env = entry.as_object_mut().expect("objeto").entry("env").or_insert_with(|| json!({}));
    if !env.is_object() {
        *env = json!({});
    }
    env.as_object_mut()
        .expect("objeto")
        .insert("GIDEONDB_DATA_DIR".to_string(), json!(data_dir));
    servers
        .as_object_mut()
        .expect("objeto")
        .insert("gideondb".to_string(), entry);
    let text = serde_json::to_string_pretty(&root)
        .map_err(|_| AppError::message("Não foi possível montar a configuração do agente."))?;
    Ok(format!("{text}\n"))
}

#[cfg(test)]
mod tests {
    use super::{client_status, config_path_in, merge_config, remove_config};
    use std::path::Path;

    #[test]
    fn aponta_cada_agente_para_o_arquivo_certo() {
        let home = Path::new("C:/Users/ana");
        let app_data = Path::new("C:/Users/ana/AppData/Roaming");
        assert_eq!(
            config_path_in("cursor", home, app_data).unwrap(),
            Path::new("C:/Users/ana/.cursor/mcp.json")
        );
        assert_eq!(
            config_path_in("vscode", home, app_data).unwrap(),
            Path::new("C:/Users/ana/AppData/Roaming/Code/User/mcp.json")
        );
        assert_eq!(
            config_path_in("claude", home, app_data).unwrap(),
            Path::new("C:/Users/ana/AppData/Roaming/Claude/claude_desktop_config.json")
        );
        assert!(config_path_in("outro", home, app_data).is_err());
    }

    #[test]
    fn preserva_os_outros_servidores_e_nao_grava_senha() {
        let first = merge_config(
            r#"{"mcpServers":{"outro":{"command":"outro"}},"theme":"dark"}"#,
            "cursor",
            "node",
            &["C:/Gideon/mcp.js".to_string()],
            "C:/Users/ana/AppData/Roaming/com.gideondb.desktop",
        )
        .unwrap();
        let again = merge_config(&first, "cursor", "C:/Gideon/node.exe", &["C:/Gideon/mcp.js".to_string()], "C:/dados").unwrap();
        let value: serde_json::Value = serde_json::from_str(&again).unwrap();
        assert_eq!(value["theme"], "dark");
        assert_eq!(value["mcpServers"]["outro"]["command"], "outro");
        assert_eq!(value["mcpServers"]["gideondb"]["command"], "C:/Gideon/node.exe");
        assert_eq!(value["mcpServers"]["gideondb"]["env"]["GIDEONDB_DATA_DIR"], "C:/dados");
        assert!(!again.to_lowercase().contains("password"));
        assert!(!again.to_lowercase().contains("senha"));

        let vscode = merge_config("", "vscode", "node", &["mcp.js".to_string()], "C:/dados").unwrap();
        let vscode: serde_json::Value = serde_json::from_str(&vscode).unwrap();
        assert_eq!(vscode["servers"]["gideondb"]["type"], "stdio");
        assert!(vscode.get("mcpServers").is_none());
        assert!(client_status("cursor", &again));
        assert!(!client_status("cursor", r#"{"mcpServers":{"outro":{}}}"#));

        let removed = remove_config(&again, "cursor").unwrap();
        let removed_value: serde_json::Value = serde_json::from_str(&removed).unwrap();
        assert!(removed_value["mcpServers"].get("gideondb").is_none());
        assert_eq!(removed_value["mcpServers"]["outro"]["command"], "outro");
        assert_eq!(removed_value["theme"], "dark");
        assert!(!client_status("cursor", &removed));
    }
}
