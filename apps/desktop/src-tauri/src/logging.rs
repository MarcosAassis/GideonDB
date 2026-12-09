use std::path::Path;

use serde_json::Value;
use tracing_appender::rolling;

use crate::error::AppError;

pub fn init(log_dir: &Path) -> Result<(), AppError> {
    let appender = rolling::daily(log_dir, "gideondb.log");
    let (writer, guard) = tracing_appender::non_blocking(appender);
    tracing_subscriber::fmt()
        .with_writer(writer)
        .with_ansi(false)
        .with_max_level(tracing::Level::INFO)
        .init();
    // O guard precisa viver até o fim do processo, senão o arquivo para de receber logs.
    std::mem::forget(guard);
    eprintln!("GideonDB. Logs em {}", log_dir.display());
    Ok(())
}

fn is_sensitive(key: &str) -> bool {
    let normalized = key.to_ascii_lowercase().replace(['_', '-'], "");
    normalized.contains("password")
        || normalized.contains("secret")
        || normalized.contains("connectionstring")
}

pub fn redact_json(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, inner) in map.iter_mut() {
                if is_sensitive(key) {
                    *inner = Value::String("***".to_string());
                } else {
                    redact_json(inner);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                redact_json(item);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::redact_json;
    use serde_json::json;

    #[test]
    fn redige_senha_aninhada() {
        let mut value = json!({
            "config": { "password": "s3cret-horse", "host": "localhost" },
            "list": [{ "db_password": "outra", "connectionString": "postgres://a:b@h/db" }]
        });
        redact_json(&mut value);
        assert_eq!(value["config"]["password"], "***");
        assert_eq!(value["config"]["host"], "localhost");
        assert_eq!(value["list"][0]["db_password"], "***");
        assert_eq!(value["list"][0]["connectionString"], "***");
    }
}
