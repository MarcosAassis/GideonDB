mod commands;
mod assistant_host;
mod connection_service;
mod db;
mod driver_host;
mod error;
mod logging;
mod license;
mod mcp_config;
mod models;
mod secrets;

use std::sync::{Arc, Mutex};

use tauri::Manager;

use crate::secrets::SecretStore;

pub struct AppState {
    pub db: Arc<Mutex<db::Database>>,
    pub secrets: Arc<dyn SecretStore>,
    pub host: Arc<driver_host::DriverHost>,
    pub assistant: Arc<assistant_host::AssistantHost>,
    pub assistant_license: Arc<license::AssistantLicense>,
}

pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let log_dir = data_dir.join("logs");
            std::fs::create_dir_all(&log_dir)?;
            logging::init(&log_dir)?;
            tracing::info!("GideonDB iniciado");

            let database = db::Database::open(&data_dir.join("gideondb.sqlite"))?;
            let bundle_dir = if cfg!(windows) && !tauri::is_dev() {
                Some(app.path().resource_dir()?.join("driver-host"))
            } else {
                None
            };
            let host = driver_host::DriverHost::new(bundle_dir.clone());
            let assistant = assistant_host::AssistantHost::new(bundle_dir, data_dir.clone());
            let assistant_license = license::AssistantLicense::new(data_dir);
            app.manage(AppState {
                db: Arc::new(Mutex::new(database)),
                secrets: Arc::new(secrets::KeyringStore),
                host: Arc::new(host),
                assistant: Arc::new(assistant),
                assistant_license: Arc::new(assistant_license),
            });
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::list_groups,
            commands::create_group,
            commands::rename_group,
            commands::delete_group,
            commands::list_connections,
            commands::save_connection,
            commands::delete_connection,
            commands::duplicate_connection,
            commands::test_connection,
            commands::connect_connection,
            commands::disconnect_connection,
            commands::active_sessions,
            commands::get_settings,
            commands::update_settings,
            commands::app_paths,
            commands::execute_sql,
            commands::fetch_page,
            commands::cancel_sql,
            commands::list_catalog,
            commands::list_database_catalog,
            commands::list_table_columns,
            commands::list_history,
            commands::clear_history,
            commands::list_assistant_conversations,
            commands::get_assistant_conversation,
            commands::save_assistant_conversation,
            commands::delete_assistant_conversation,
            commands::list_assistant_snippets,
            commands::save_assistant_snippet,
            commands::delete_assistant_snippet,
            commands::list_favorites,
            commands::set_favorite,
            commands::list_scripts,
            commands::save_script,
            commands::set_script_favorite,
            commands::delete_script,
            commands::list_script_groups,
            commands::create_script_group,
            commands::rename_script_group,
            commands::delete_script_group,
            commands::set_script_group,
            commands::write_sql_file,
            commands::write_export_file,
            commands::read_sql_file,
            commands::list_sql_files,
            commands::ping_driver_host,
            commands::install_mcp,
            commands::mcp_clients,
            commands::remove_mcp,
            commands::assistant_run,
            commands::assistant_cancel,
            commands::assistant_status,
            commands::assistant_auth_status,
            commands::assistant_license_status,
        ])
        .run(tauri::generate_context!())
        .expect("falha ao iniciar o GideonDB");
}
