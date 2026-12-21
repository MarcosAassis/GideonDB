use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::driver_host::{bind_process_to_job, windows_verbatim_path};
use crate::error::AppError;

struct AssistantProcess {
    child: Child,
    stdin: ChildStdin,
    requests: Arc<AssistantRequests>,
}

impl Drop for AssistantProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct AssistantRequests {
    pending: Mutex<Option<HashMap<String, Sender<String>>>>,
    events: Mutex<Vec<Value>>,
    listeners: Mutex<HashMap<String, Sender<Value>>>,
}

impl AssistantRequests {
    fn new() -> Self {
        Self {
            pending: Mutex::new(Some(HashMap::new())),
            events: Mutex::new(Vec::new()),
            listeners: Mutex::new(HashMap::new()),
        }
    }

    fn is_open(&self) -> bool {
        self.pending.lock().is_ok_and(|pending| pending.is_some())
    }

    fn register(&self, id: String, sender: Sender<String>) -> Result<(), AppError> {
        let mut pending = self.pending.lock().map_err(|_| assistant_busy())?;
        pending.as_mut().ok_or_else(assistant_closed)?.insert(id, sender);
        Ok(())
    }

    fn take(&self, id: &str) -> Option<Sender<String>> {
        self.pending.lock().ok()?.as_mut()?.remove(id)
    }

    fn close(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.take();
        }
        if let Ok(mut listeners) = self.listeners.lock() {
            listeners.clear();
        }
    }

    fn push_event(&self, event: Value) {
        if let Ok(mut events) = self.events.lock() {
            events.push(event.clone());
        }
        let Some(request_id) = event.get("requestId").and_then(Value::as_str) else {
            return;
        };
        if let Ok(listeners) = self.listeners.lock() {
            if let Some(listener) = listeners.get(request_id) {
                let _ = listener.send(event);
            }
        }
    }

    fn register_listener(&self, request_id: String, sender: Sender<Value>) -> Result<(), AppError> {
        self.listeners
            .lock()
            .map_err(|_| assistant_busy())?
            .insert(request_id, sender);
        Ok(())
    }

    fn remove_listener(&self, request_id: &str) {
        if let Ok(mut listeners) = self.listeners.lock() {
            listeners.remove(request_id);
        }
    }

    fn take_events(&self) -> Vec<Value> {
        self.events.lock().map(|mut events| std::mem::take(&mut *events)).unwrap_or_default()
    }
}

pub struct AssistantHost {
    script: PathBuf,
    mcp_script: PathBuf,
    node: PathBuf,
    data_dir: PathBuf,
    lifecycle: Mutex<()>,
    inner: Mutex<Option<AssistantProcess>>,
}

impl AssistantHost {
    pub fn new(bundle_dir: Option<PathBuf>, data_dir: PathBuf) -> Self {
        let script = std::env::var_os("GIDEON_ASSISTANT_HOST")
            .map(PathBuf::from)
            .or_else(|| bundle_dir.as_ref().map(|dir| dir.join("assistant-host").join("dist").join("index.js")))
            .unwrap_or_else(resolve_script_path);
        let mcp_script = std::env::var_os("GIDEONDB_MCP_SERVER")
            .map(PathBuf::from)
            .or_else(|| bundle_dir.as_ref().map(|dir| dir.join("dist").join("mcp").join("main.js")))
            .unwrap_or_else(resolve_mcp_script_path);
        let node = std::env::var_os("GIDEON_NODE")
            .map(PathBuf::from)
            .or_else(|| bundle_dir.as_ref().map(|dir| dir.join("node.exe")))
            .unwrap_or_else(|| PathBuf::from("node"));
        Self {
            script,
            mcp_script,
            node,
            data_dir,
            lifecycle: Mutex::new(()),
            inner: Mutex::new(None),
        }
    }

    pub fn run<F>(&self, request: Value, timeout: Duration, on_event: F) -> Result<Value, AppError>
    where
        F: Fn(Value),
    {
        let requests = self.ensure_started()?;
        let request_id = request
            .get("requestId")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let (event_sender, event_receiver) = mpsc::channel();
        requests.register_listener(request_id.clone(), event_sender)?;
        let result = self.raw_request_with_events(
            &requests,
            "run",
            json!({ "request": request }),
            timeout,
            Some(&event_receiver),
            &on_event,
        );
        requests.remove_listener(&request_id);
        let mut result = result?;
        if let Some(object) = result.as_object_mut() {
            object.insert("events".to_string(), Value::Array(requests.take_events()));
        }
        Ok(result)
    }

    pub fn cancel(&self, request_id: String) -> Result<Value, AppError> {
        let requests = self.ensure_started()?;
        self.raw_request(
            &requests,
            "cancel",
            json!({ "requestId": request_id }),
            Duration::from_secs(8),
        )
    }

    pub fn status(&self) -> Result<Value, AppError> {
        let requests = self.ensure_started()?;
        self.raw_request(&requests, "status", json!({}), Duration::from_secs(8))
    }

    pub fn auth_status(&self) -> Result<Value, AppError> {
        let requests = self.ensure_started()?;
        self.raw_request(&requests, "auth_status", json!({}), Duration::from_secs(20))
    }

    fn ensure_started(&self) -> Result<Arc<AssistantRequests>, AppError> {
        let _guard = self.lifecycle.lock().map_err(|_| assistant_busy())?;
        if let Some(requests) = self.running_requests()? {
            return Ok(requests);
        }
        let requests = self.start()?;
        if let Err(error) = self.raw_request(&requests, "ping", json!({}), Duration::from_secs(10)) {
            self.kill_process(&requests);
            return Err(error);
        }
        Ok(requests)
    }

    fn running_requests(&self) -> Result<Option<Arc<AssistantRequests>>, AppError> {
        let mut inner = self.inner.lock().map_err(|_| assistant_busy())?;
        if let Some(process) = inner.as_mut() {
            if process.requests.is_open() && matches!(process.child.try_wait(), Ok(None)) {
                return Ok(Some(Arc::clone(&process.requests)));
            }
        }
        let retired = inner.take();
        drop(retired);
        Ok(None)
    }

    fn start(&self) -> Result<Arc<AssistantRequests>, AppError> {
        if !self.script.is_file() {
            return Err(AppError::message(format!(
                "O host da assistente não foi encontrado em {}.",
                self.script.display()
            )));
        }
        if !self.mcp_script.is_file() {
            return Err(AppError::message(format!(
                "O servidor MCP do GideonDB não foi encontrado em {}.",
                self.mcp_script.display()
            )));
        }
        let mut command = Command::new(&self.node);
        if windows_verbatim_path(&self.script) {
            command.arg("--preserve-symlinks-main");
        }
        command
            .arg(&self.script)
            .env("NODE_NO_WARNINGS", "1")
            .env("GIDEONDB_DATA_DIR", &self.data_dir)
            .env("GIDEONDB_MCP_SERVER", &self.mcp_script)
            .env_remove("OPENAI_API_KEY")
            .env_remove("CODEX_API_KEY")
            .env_remove("CODEX_ACCESS_TOKEN")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command.spawn().map_err(|error| {
            AppError::message(format!("Não foi possível iniciar o host da assistente: {error}"))
        })?;
        #[cfg(windows)]
        bind_process_to_job(&child);
        let (Some(stdin), Some(stdout), Some(stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(AppError::message("Não foi possível abrir os canais do host da assistente."));
        };
        let requests = Arc::new(AssistantRequests::new());
        let process = AssistantProcess {
            child,
            stdin,
            requests: Arc::clone(&requests),
        };
        let reader_requests = Arc::clone(&requests);
        thread::Builder::new()
            .name("Gideon-Assistant-Stdout".to_string())
            .spawn(move || read_stdout(BufReader::new(stdout), &reader_requests))?;
        thread::Builder::new()
            .name("Gideon-Assistant-Stderr".to_string())
            .spawn(move || read_stderr(BufReader::new(stderr)))?;
        let retired = self.inner.lock().map_err(|_| assistant_busy())?.replace(process);
        drop(retired);
        Ok(requests)
    }

    fn raw_request(
        &self,
        requests: &Arc<AssistantRequests>,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, AppError> {
        self.raw_request_with_events(requests, method, params, timeout, None, &|_| {})
    }

    fn raw_request_with_events(
        &self,
        requests: &Arc<AssistantRequests>,
        method: &str,
        params: Value,
        timeout: Duration,
        event_receiver: Option<&Receiver<Value>>,
        on_event: &dyn Fn(Value),
    ) -> Result<Value, AppError> {
        tracing::trace!(method, "pedido ao host da assistente");
        let id = uuid::Uuid::new_v4().to_string();
        let line = serde_json::to_string(&json!({ "id": id, "method": method, "params": params }))?;
        let (tx, rx) = mpsc::channel();
        {
            let mut inner = self.inner.lock().map_err(|_| assistant_busy())?;
            let process = inner
                .as_mut()
                .filter(|process| Arc::ptr_eq(&process.requests, requests))
                .ok_or_else(assistant_closed)?;
            requests.register(id.clone(), tx)?;
            if writeln!(process.stdin, "{line}").and_then(|_| process.stdin.flush()).is_err() {
                requests.close();
                let retired = inner.take();
                drop(inner);
                drop(retired);
                return Err(assistant_closed());
            }
        }
        let deadline = Instant::now() + timeout;
        loop {
            forward_events(event_receiver, on_event);
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                let _ = requests.take(&id);
                return Err(AppError::message("O host da assistente não respondeu a tempo."));
            }
            match rx.recv_timeout(remaining.min(Duration::from_millis(100))) {
                Ok(response) => {
                    forward_events(event_receiver, on_event);
                    return parse_response(&response);
                }
                Err(RecvTimeoutError::Disconnected) => return Err(assistant_closed()),
                Err(RecvTimeoutError::Timeout) => continue,
            }
        }
    }

    fn kill_process(&self, requests: &Arc<AssistantRequests>) {
        requests.close();
        let retired = self.inner.lock().ok().and_then(|mut inner| {
            if inner.as_ref().is_some_and(|process| Arc::ptr_eq(&process.requests, requests)) {
                inner.take()
            } else {
                None
            }
        });
        drop(retired);
    }
}

fn assistant_busy() -> AppError {
    AppError::message("O host da assistente está ocupado.")
}

fn assistant_closed() -> AppError {
    AppError::message("O host da assistente encerrou.")
}

fn forward_events(receiver: Option<&Receiver<Value>>, on_event: &dyn Fn(Value)) {
    if let Some(receiver) = receiver {
        for event in receiver.try_iter() {
            on_event(event);
        }
    }
}

fn resolve_script_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..")
        .join("services")
        .join("assistant-host")
        .join("dist")
        .join("index.js")
}

fn resolve_mcp_script_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..")
        .join("services")
        .join("driver-host")
        .join("dist")
        .join("mcp")
        .join("main.js")
}

fn parse_response(line: &str) -> Result<Value, AppError> {
    let value: Value = serde_json::from_str(line).map_err(|_| AppError::message("Resposta inválida do host da assistente."))?;
    if value.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(value.get("result").cloned().unwrap_or(Value::Null))
    } else {
        let message = value.pointer("/error/message").and_then(Value::as_str).unwrap_or("Falha no host da assistente.");
        Err(AppError::message(message.to_string()))
    }
}

fn read_stdout(reader: impl BufRead, requests: &AssistantRequests) {
    for line in reader.lines().map_while(Result::ok) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else { continue };
        if let Some(id) = value.get("id").and_then(Value::as_str) {
            if let Some(sender) = requests.take(id) {
                let _ = sender.send(line);
            }
        } else if let Some(event) = value.get("event") {
            requests.push_event(event.clone());
        }
    }
    requests.close();
}

fn read_stderr(reader: impl BufRead) {
    for line in reader.lines().map_while(Result::ok) {
        tracing::info!(target: "assistant_host", "{line}");
    }
}

#[cfg(test)]
mod tests {
    use super::{parse_response, AssistantHost, AssistantRequests};
    use serde_json::json;
    use std::sync::mpsc;
    use std::path::PathBuf;

    #[test]
    fn resposta_do_host_da_assistente_preserva_resultado_e_erros() {
        assert_eq!(parse_response(r#"{"id":"a","ok":true,"result":{"answer":"ok"}}"#).unwrap(), json!({"answer":"ok"}));
        assert!(parse_response(r#"{"id":"a","ok":false,"error":{"message":"falhou"}}"#).is_err());
    }

    #[test]
    fn localiza_o_script_do_host_da_assistente_no_workspace() {
        let host = AssistantHost::new(None, PathBuf::from("data"));
        assert!(host.script.ends_with("services/assistant-host/dist/index.js"));
        assert!(host.mcp_script.ends_with("services/driver-host/dist/mcp/main.js"));
    }

    #[test]
    fn encaminha_eventos_da_solicitacao_ativa() {
        let requests = AssistantRequests::new();
        let (sender, receiver) = mpsc::channel();
        requests.register_listener("request-01".to_string(), sender).unwrap();
        requests.push_event(json!({ "type": "text_delta", "requestId": "request-01", "text": "ok" }));
        assert_eq!(receiver.recv().unwrap()["text"], "ok");
    }
}
