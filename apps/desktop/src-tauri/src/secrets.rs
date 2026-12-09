#[cfg(test)]
use std::collections::HashMap;
#[cfg(test)]
use std::sync::Mutex;

use keyring::Entry;
use zeroize::Zeroize;

use crate::error::AppError;

const SERVICE: &str = "GideonDB";

pub trait SecretStore: Send + Sync {
    fn store(&self, account: &str, secret: &str) -> Result<(), AppError>;
    fn load(&self, account: &str) -> Result<Option<String>, AppError>;
    fn remove(&self, account: &str) -> Result<(), AppError>;
}

pub struct ZeroizeOnDrop(String);

impl ZeroizeOnDrop {
    pub fn new(value: String) -> Self {
        Self(value)
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl Drop for ZeroizeOnDrop {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

pub struct KeyringStore;

impl SecretStore for KeyringStore {
    fn store(&self, account: &str, secret: &str) -> Result<(), AppError> {
        let entry = Entry::new(SERVICE, account).map_err(keyring_failure)?;
        entry.set_password(secret).map_err(keyring_failure)
    }

    fn load(&self, account: &str) -> Result<Option<String>, AppError> {
        let entry = Entry::new(SERVICE, account).map_err(keyring_failure)?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(keyring_failure(error)),
        }
    }

    fn remove(&self, account: &str) -> Result<(), AppError> {
        let entry = Entry::new(SERVICE, account).map_err(keyring_failure)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(keyring_failure(error)),
        }
    }
}

fn keyring_failure(error: keyring::Error) -> AppError {
    tracing::warn!(%error, "falha no cofre de credenciais");
    AppError::message("Não foi possível acessar o cofre de credenciais do Windows.")
}

#[cfg(test)]
pub struct MemoryStore {
    values: Mutex<HashMap<String, String>>,
}

#[cfg(test)]
impl MemoryStore {
    pub fn new() -> Self {
        Self {
            values: Mutex::new(HashMap::new()),
        }
    }

    pub fn get(&self, account: &str) -> Option<String> {
        self.values.lock().expect("memória de segredo").get(account).cloned()
    }
}

#[cfg(test)]
impl SecretStore for MemoryStore {
    fn store(&self, account: &str, secret: &str) -> Result<(), AppError> {
        self.values
            .lock()
            .expect("memória de segredo")
            .insert(account.to_string(), secret.to_string());
        Ok(())
    }

    fn load(&self, account: &str) -> Result<Option<String>, AppError> {
        Ok(self.get(account))
    }

    fn remove(&self, account: &str) -> Result<(), AppError> {
        self.values.lock().expect("memória de segredo").remove(account);
        Ok(())
    }
}
