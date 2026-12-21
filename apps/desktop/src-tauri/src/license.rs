use std::fs;
use std::path::PathBuf;
#[cfg(test)]
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::AppError;

const LICENSE_FILE: &str = "gideon-assistant.license.json";
const LICENSE_PRODUCT: &str = "gideondb-assistant";
const LICENSE_PREFIX: &str = "GIDEON-ASSISTANT-LOCAL-";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LicenseFile {
    format_version: u32,
    product: String,
    key: String,
    machine: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantLicenseStatus {
    pub licensed: bool,
    pub message: String,
}

pub struct AssistantLicense {
    path: PathBuf,
}

impl AssistantLicense {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            path: data_dir.join(LICENSE_FILE),
        }
    }

    pub fn status(&self) -> AssistantLicenseStatus {
        let raw = match fs::read_to_string(&self.path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return unavailable_status();
            }
            Err(error) => {
                tracing::warn!(path = %self.path.display(), %error, "não foi possível ler a licença local da assistente");
                return AssistantLicenseStatus {
                    licensed: false,
                    message: "A GideonAssistent estará disponível em breve para esta instalação.".to_string(),
                };
            }
        };

        let license = match serde_json::from_str::<LicenseFile>(&raw) {
            Ok(license) => license,
            Err(error) => {
                tracing::warn!(path = %self.path.display(), %error, "licença local inválida");
                return invalid_status();
            }
        };

        if license.format_version != 1
            || license.product != LICENSE_PRODUCT
            || !valid_key(&license.key)
            || license.machine != machine_identity()
        {
            return invalid_status();
        }

        AssistantLicenseStatus {
            licensed: true,
            message: "Licença local da GideonAssistent ativa nesta máquina.".to_string(),
        }
    }

    pub fn ensure_enabled(&self) -> Result<(), AppError> {
        let status = self.status();
        if status.licensed {
            Ok(())
        } else {
            Err(AppError::message(status.message))
        }
    }

    #[cfg(test)]
    pub fn path(&self) -> &Path {
        &self.path
    }
}

fn valid_key(key: &str) -> bool {
    let Some(suffix) = key.strip_prefix(LICENSE_PREFIX) else {
        return false;
    };
    suffix.len() == 32 && suffix.chars().all(|character| character.is_ascii_hexdigit())
}

fn machine_identity() -> String {
    let user = std::env::var("USERNAME").unwrap_or_default();
    let computer = std::env::var("COMPUTERNAME").unwrap_or_default();
    format!("{user}@{computer}")
}

fn unavailable_status() -> AssistantLicenseStatus {
    AssistantLicenseStatus {
        licensed: false,
        message: "A GideonAssistent estará disponível em breve para esta instalação.".to_string(),
    }
}

fn invalid_status() -> AssistantLicenseStatus {
    AssistantLicenseStatus {
        licensed: false,
        message: "A licença local da GideonAssistent não é válida. Ela estará disponível em breve para esta instalação.".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::{AssistantLicense, LICENSE_PRODUCT};
    use std::fs;

    #[test]
    fn sem_arquivo_informa_que_a_assistente_ainda_nao_esta_disponivel() {
        let dir = tempfile::tempdir().unwrap();
        let license = AssistantLicense::new(dir.path().to_path_buf());
        let status = license.status();
        assert!(!status.licensed);
        assert!(status.message.contains("disponível em breve"));
    }

    #[test]
    fn aceita_a_chave_local_no_formato_definido() {
        let dir = tempfile::tempdir().unwrap();
        let license = AssistantLicense::new(dir.path().to_path_buf());
        fs::write(
            license.path(),
            format!(
                r#"{{"formatVersion":1,"product":"{LICENSE_PRODUCT}","key":"GIDEON-ASSISTANT-LOCAL-0123456789abcdef0123456789abcdef","machine":"{}"}}"#,
                super::machine_identity()
            ),
        )
        .unwrap();
        assert!(license.status().licensed);
        assert!(license.ensure_enabled().is_ok());
    }

    #[test]
    fn recusa_produto_ou_chave_invalidos() {
        let dir = tempfile::tempdir().unwrap();
        let license = AssistantLicense::new(dir.path().to_path_buf());
        fs::write(
            license.path(),
            format!(
                r#"{{"formatVersion":1,"product":"outro-produto","key":"GIDEON-ASSISTANT-LOCAL-0123456789abcdef0123456789abcdef","machine":"{}"}}"#,
                super::machine_identity()
            ),
        )
        .unwrap();
        assert!(!license.status().licensed);
    }
}
