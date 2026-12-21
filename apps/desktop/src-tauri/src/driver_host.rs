use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

use crate::error::AppError;
use crate::logging::redact_json;

struct HostProcess {
    child: Child,
    stdin: ChildStdin,
    requests: Arc<HostRequests>,
}

impl Drop for HostProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct HostRequests {
    // Each stdout reader owns its generation's senders. None means it can no longer reply.
    pending: Mutex<Option<HashMap<String, Sender<String>>>>,
}

impl HostRequests {
    fn new() -> Self {
        Self {
            pending: Mutex::new(Some(HashMap::new())),
        }
    }

    fn is_open(&self) -> bool {
        self.pending.lock().is_ok_and(|pending| pending.is_some())
    }

    fn register(&self, id: String, sender: Sender<String>) -> Result<(), AppError> {
        let mut pending = self.pending.lock().map_err(|_| host_busy())?;
        pending.as_mut().ok_or_else(host_closed)?.insert(id, sender);
        Ok(())
    }

    fn take(&self, id: &str) -> Option<Sender<String>> {
        self.pending.lock().ok()?.as_mut()?.remove(id)
    }

    fn close(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            // Dropping the senders wakes every waiter with Disconnected.
            pending.take();
        }
    }
}

pub struct DriverHost {
    script: PathBuf,
    node: PathBuf,
    lifecycle: Mutex<()>,
    inner: Mutex<Option<HostProcess>>,
}

impl DriverHost {
    pub fn new(bundle_dir: Option<PathBuf>) -> Self {
        let script = std::env::var_os("GIDEON_DRIVER_HOST")
            .map(PathBuf::from)
            .or_else(|| bundle_dir.as_ref().map(|dir| dir.join("dist/index.js")))
            .unwrap_or_else(resolve_script_path);
        let node = std::env::var_os("GIDEON_NODE")
            .map(PathBuf::from)
            .or_else(|| bundle_dir.map(|dir| dir.join("node.exe")))
            .unwrap_or_else(|| PathBuf::from("node"));
        Self {
            script,
            node,
            lifecycle: Mutex::new(()),
            inner: Mutex::new(None),
        }
    }

    /// Comando do servidor MCP. Usa o mesmo Node do host e não inclui senha.
    pub fn mcp_launch(&self) -> Result<(String, Vec<String>), AppError> {
        let script = self.script.with_file_name("mcp").join("main.js");
        if !script.is_file() {
            return Err(AppError::message(
                "O servidor do agente ainda não está nesta instalação. Atualize o GideonDB ou gere o host de drivers.",
            ));
        }
        let mut args = Vec::new();
        if windows_verbatim_path(&script) {
            // O host interno já passa esta flag: sem ela o realpath do Node
            // faz lstat em "C:" e o processo morre com EISDIR antes do MCP subir.
            args.push("--preserve-symlinks-main".to_string());
        }
        args.push(script.display().to_string());
        Ok((resolve_executable(&self.node), args))
    }

    pub fn is_running(&self) -> bool {
        self.running_requests()
            .is_ok_and(|running| running.is_some())
    }

    pub fn call(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, AppError> {
        self.call_with(method, params, Some(timeout), || self.node_command())
    }

    /// Espera a resposta sem prazo. Usado na execução, que pode levar vários minutos.
    pub fn call_wait(&self, method: &str, params: Value) -> Result<Value, AppError> {
        self.call_with(method, params, None, || self.node_command())
    }

    fn call_with(
        &self,
        method: &str,
        params: Value,
        timeout: Option<Duration>,
        command: impl FnOnce() -> Result<Command, AppError>,
    ) -> Result<Value, AppError> {
        let requests = self.ensure_started(command)?;
        self.raw_request(&requests, method, params, timeout)
    }

    fn running_requests(&self) -> Result<Option<Arc<HostRequests>>, AppError> {
        let mut inner = self.inner.lock().map_err(|_| host_busy())?;
        if let Some(process) = inner.as_mut() {
            if process.requests.is_open() && matches!(process.child.try_wait(), Ok(None)) {
                return Ok(Some(Arc::clone(&process.requests)));
            }
        }
        let retired = inner.take();
        drop(inner);
        // Even if try_wait observed an exit, stdout may still have buffered replies.
        // Its reader can finish delivering those replies before closing this generation.
        drop(retired);
        Ok(None)
    }

    fn ensure_started(
        &self,
        command: impl FnOnce() -> Result<Command, AppError>,
    ) -> Result<Arc<HostRequests>, AppError> {
        let _guard = self.lifecycle.lock().map_err(|_| host_busy())?;
        if let Some(requests) = self.running_requests()? {
            return Ok(requests);
        }
        let requests = self.start(command()?)?;
        if let Err(error) = self.raw_request(&requests, "ping", json!({}), Some(Duration::from_secs(10)))
        {
            self.kill_process(&requests);
            return Err(error);
        }
        Ok(requests)
    }

    fn node_command(&self) -> Result<Command, AppError> {
        if !self.script.exists() {
            return Err(AppError::message(format!(
                "O host de drivers não foi encontrado em {}.",
                self.script.display()
            )));
        }

        let mut command = Command::new(&self.node);
        if windows_verbatim_path(&self.script) {
            // Tauri resolve os recursos com caminhos \\?\. O realpath do
            // carregador de entrada do Node pode tentar acessar "C:" como arquivo.
            command.arg("--preserve-symlinks-main");
        }
        command.arg(&self.script).env("NODE_NO_WARNINGS", "1");
        Ok(command)
    }

    fn start(&self, mut command: Command) -> Result<Arc<HostRequests>, AppError> {
        command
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
            AppError::message(format!(
                "Não foi possível iniciar o host de drivers com {}: {error}",
                command.get_program().to_string_lossy()
            ))
        })?;
        // O atualizador chama process::exit e pula o Drop que mataria este filho.
        // O job encerra o host quando o processo do GideonDB some, soltando os .node.
        #[cfg(windows)]
        bind_process_to_job(&child);
        let (Some(stdin), Some(stdout), Some(stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(AppError::message(
                "Não foi possível abrir os canais do host de drivers.",
            ));
        };
        let requests = Arc::new(HostRequests::new());
        let process = HostProcess {
            child,
            stdin,
            requests: Arc::clone(&requests),
        };
        let reader_requests = Arc::clone(&requests);
        thread::Builder::new()
            .spawn(move || read_stdout(BufReader::new(stdout), &reader_requests))?;
        spawn_stderr(stderr)?;

        let retired = self.inner.lock().map_err(|_| host_busy())?.replace(process);
        drop(retired);
        Ok(requests)
    }

    fn raw_request(
        &self,
        requests: &Arc<HostRequests>,
        method: &str,
        mut params: Value,
        timeout: Option<Duration>,
    ) -> Result<Value, AppError> {
        if tracing::enabled!(tracing::Level::TRACE) {
            let mut preview = params.clone();
            redact_json(&mut preview);
            tracing::trace!(method, params = %preview, "pedido ao host de drivers");
        }

        let id = uuid::Uuid::new_v4().to_string();
        let line = serde_json::to_string(&json!({
            "id": id,
            "method": method,
            "params": params,
        }))?;
        redact_json(&mut params);

        let (tx, rx) = mpsc::channel();
        {
            let mut inner = self.inner.lock().map_err(|_| host_busy())?;
            let process = inner
                .as_mut()
                .filter(|process| Arc::ptr_eq(&process.requests, requests))
                .ok_or_else(host_closed)?;
            requests.register(id.clone(), tx)?;
            let stdin = &mut process.stdin;
            if writeln!(stdin, "{line}")
                .and_then(|_| stdin.flush())
                .is_err()
            {
                requests.close();
                let retired = inner.take();
                drop(inner);
                drop(retired);
                return Err(host_closed());
            }
        }

        let received = match timeout {
            Some(limit) => rx.recv_timeout(limit),
            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        match received {
            Ok(response) => parse_response(&response),
            Err(RecvTimeoutError::Disconnected) => Err(host_closed()),
            Err(RecvTimeoutError::Timeout) => {
                // Abandona só este pedido. Encerrar o processo fecharia todas as sessões.
                let _ = requests.take(&id);
                Err(AppError::message(
                    "O host de drivers não respondeu a tempo.",
                ))
            }
        }
    }

    fn kill_process(&self, requests: &Arc<HostRequests>) {
        requests.close();
        let retired = self.inner.lock().ok().and_then(|mut inner| {
            if inner
                .as_ref()
                .is_some_and(|process| Arc::ptr_eq(&process.requests, requests))
            {
                inner.take()
            } else {
                None
            }
        });
        drop(retired);
    }
}

fn host_busy() -> AppError {
    AppError::message("O host de drivers está ocupado.")
}

fn host_closed() -> AppError {
    AppError::message("O host de drivers encerrou. Conecte-se novamente.")
}

pub(crate) fn windows_verbatim_path(path: &std::path::Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        matches!(
            path.components().next(),
            Some(Component::Prefix(prefix))
                if matches!(prefix.kind(), Prefix::VerbatimDisk(_) | Prefix::VerbatimUNC(_, _) | Prefix::Verbatim(_))
        )
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

fn resolve_executable(node: &std::path::Path) -> String {
    if node.is_absolute() {
        return node.display().to_string();
    }
    #[cfg(windows)]
    if let Some(found) = windows_executable("node") {
        return found;
    }
    node.display().to_string()
}

#[cfg(windows)]
fn windows_executable(name: &str) -> Option<String> {
    let output = std::process::Command::new("where.exe").arg(name).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    let path = text.lines().next()?.trim();
    if path.is_empty() { None } else { Some(path.to_string()) }
}

fn resolve_script_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..")
        .join("services")
        .join("driver-host")
        .join("dist")
        .join("index.js")
}

fn parse_response(line: &str) -> Result<Value, AppError> {
    let value: Value = serde_json::from_str(line)
        .map_err(|_| AppError::message("Resposta inválida do host de drivers."))?;
    if value.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(value.get("result").cloned().unwrap_or(Value::Null))
    } else {
        let message = value
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("Falha no host de drivers.");
        Err(AppError::message(message.to_string()))
    }
}

fn read_stdout(reader: impl BufRead, requests: &HostRequests) {
    for line in reader.lines().map_while(Result::ok) {
        let id = serde_json::from_str::<Value>(&line)
            .ok()
            .and_then(|value| value.get("id").and_then(Value::as_str).map(str::to_string));
        if let Some(sender) = id.as_deref().and_then(|id| requests.take(id)) {
            let _ = sender.send(line);
        }
    }
    requests.close();
}

fn spawn_stderr(stderr: std::process::ChildStderr) -> std::io::Result<()> {
    thread::Builder::new().spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            tracing::info!(target: "driver_host", "{line}");
        }
    })?;
    Ok(())
}

/// Vincula o host a um job que morre junto com o GideonDB.
/// `std::process::exit`, usado pelo atualizador, não executa `Drop`.
#[cfg(all(windows, target_pointer_width = "64"))]
pub(crate) fn bind_process_to_job(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;

    static JOB: OnceLock<isize> = OnceLock::new();
    let job = *JOB.get_or_init(|| create_kill_on_close_job().unwrap_or(0));
    if job == 0 {
        return;
    }
    let assigned = unsafe { assign_process_to_job(job as *mut _, child.as_raw_handle() as *mut _) };
    if !assigned {
        tracing::warn!("não foi possível vincular o host de drivers ao encerramento do aplicativo");
    }
}

#[cfg(all(windows, not(target_pointer_width = "64")))]
pub(crate) fn bind_process_to_job(_child: &Child) {}

#[cfg(all(windows, target_pointer_width = "64"))]
fn create_kill_on_close_job() -> Option<isize> {
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    // A flag de encerrar ao fechar o handle só é aceita na estrutura estendida.
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;

    #[repr(C)]
    struct BasicLimit {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        _pad0: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        _pad1: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct ExtendedLimit {
        basic: BasicLimit,
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    const _: () = assert!(std::mem::offset_of!(BasicLimit, limit_flags) == 16);
    const _: () = assert!(std::mem::size_of::<BasicLimit>() == 64);
    const _: () = assert!(std::mem::size_of::<ExtendedLimit>() == 144);

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attrs: *mut core::ffi::c_void, name: *const u16) -> *mut core::ffi::c_void;
        fn SetInformationJobObject(
            job: *mut core::ffi::c_void,
            class: u32,
            info: *const core::ffi::c_void,
            len: u32,
        ) -> i32;
        fn CloseHandle(handle: *mut core::ffi::c_void) -> i32;
    }

    unsafe {
        let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
        if job.is_null() {
            return None;
        }
        let info = ExtendedLimit {
            basic: BasicLimit {
                per_process_user_time_limit: 0,
                per_job_user_time_limit: 0,
                limit_flags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                _pad0: 0,
                minimum_working_set_size: 0,
                maximum_working_set_size: 0,
                active_process_limit: 0,
                _pad1: 0,
                affinity: 0,
                priority_class: 0,
                scheduling_class: 0,
            },
            read_operation_count: 0,
            write_operation_count: 0,
            other_operation_count: 0,
            read_transfer_count: 0,
            write_transfer_count: 0,
            other_transfer_count: 0,
            process_memory_limit: 0,
            job_memory_limit: 0,
            peak_process_memory_used: 0,
            peak_job_memory_used: 0,
        };
        let ok = SetInformationJobObject(
            job,
            JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
            &info as *const ExtendedLimit as *const _,
            std::mem::size_of::<ExtendedLimit>() as u32,
        );
        if ok == 0 {
            CloseHandle(job);
            return None;
        }
        Some(job as isize)
    }
}

#[cfg(all(windows, target_pointer_width = "64"))]
unsafe fn assign_process_to_job(job: *mut core::ffi::c_void, process: *mut core::ffi::c_void) -> bool {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn AssignProcessToJobObject(job: *mut core::ffi::c_void, process: *mut core::ffi::c_void) -> i32;
    }
    unsafe { AssignProcessToJobObject(job, process) != 0 }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::io::Cursor;
    use std::path::Path;
    use std::sync::mpsc::{Receiver, TryRecvError};

    const TIMEOUT: Duration = Duration::from_secs(5);

    #[cfg(windows)]
    #[test]
    fn node_command_keeps_windows_verbatim_entry_point() {
        let directory = tempfile::tempdir().unwrap();
        let script = directory.path().join("index.js");
        fs::write(&script, "").unwrap();
        let verbatim = script.canonicalize().unwrap();
        assert!(verbatim.to_string_lossy().starts_with(r"\\?\"));

        for (path, expected_first_arg) in [
            (script.as_path(), script.as_os_str()),
            (
                verbatim.as_path(),
                std::ffi::OsStr::new("--preserve-symlinks-main"),
            ),
        ] {
            let host = DriverHost {
                script: path.to_path_buf(),
                ..DriverHost::new(None)
            };
            let command = host.node_command().unwrap();
            let args = command.get_args().collect::<Vec<_>>();
            assert_eq!(args.first(), Some(&expected_first_arg));
            assert_eq!(args.last(), Some(&path.as_os_str()));
        }
    }

    #[cfg(windows)]
    #[test]
    fn mcp_launch_preserves_symlinks_on_verbatim_script() {
        let directory = tempfile::tempdir().unwrap();
        let entry = directory.path().join("index.js");
        fs::write(&entry, "").unwrap();
        let mcp_dir = directory.path().join("mcp");
        fs::create_dir(&mcp_dir).unwrap();
        fs::write(mcp_dir.join("main.js"), "").unwrap();

        let plain = DriverHost {
            script: entry.clone(),
            ..DriverHost::new(None)
        };
        let (_, plain_args) = plain.mcp_launch().unwrap();
        let plain_main = entry.with_file_name("mcp").join("main.js");
        assert_eq!(plain_args, vec![plain_main.display().to_string()]);

        let verbatim = DriverHost {
            script: entry.canonicalize().unwrap(),
            ..DriverHost::new(None)
        };
        let (_, args) = verbatim.mcp_launch().unwrap();
        let verbatim_main = plain_main.canonicalize().unwrap();
        assert!(verbatim_main.to_string_lossy().starts_with(r"\\?\"));
        assert_eq!(
            args,
            vec![
                "--preserve-symlinks-main".to_string(),
                verbatim_main.display().to_string(),
            ]
        );
    }

    fn pending(requests: &HostRequests, id: &str) -> Receiver<String> {
        let (tx, rx) = mpsc::channel();
        requests.register(id.to_string(), tx).unwrap();
        rx
    }

    #[test]
    fn eof_delivers_buffered_replies_and_disconnects_all_other_requests() {
        let requests = HostRequests::new();
        let answered = pending(&requests, "answered");
        let first = pending(&requests, "first");
        let second = pending(&requests, "second");
        let reply = r#"{"id":"answered","ok":true,"result":42}"#;

        read_stdout(Cursor::new(reply), &requests);

        assert_eq!(parse_response(&answered.try_recv().unwrap()).unwrap(), 42);
        assert_eq!(first.try_recv(), Err(TryRecvError::Disconnected));
        assert_eq!(second.try_recv(), Err(TryRecvError::Disconnected));
        let (tx, _) = mpsc::channel();
        assert!(requests.register("late".to_string(), tx).is_err());
    }

    #[test]
    fn old_reader_error_does_not_close_or_deliver_replies_to_new_generation() {
        let old = HostRequests::new();
        let previous = pending(&old, "previous");
        let new = HostRequests::new();
        let current = pending(&new, "current");

        read_stdout(Cursor::new(b"{\"id\":\"current\",\"ok\":true}\n\xff"), &old);

        assert_eq!(previous.try_recv(), Err(TryRecvError::Disconnected));
        assert_eq!(current.try_recv(), Err(TryRecvError::Empty));
        read_stdout(
            Cursor::new(r#"{"id":"current","ok":true,"result":42}"#),
            &new,
        );
        assert_eq!(parse_response(&current.try_recv().unwrap()).unwrap(), 42);
    }

    #[test]
    fn failed_ping_cleans_up_and_only_a_new_call_can_start_again() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("failed");
        let host = DriverHost::new(None);

        let error = host
            .call_with("execute", json!({}), Some(TIMEOUT), || {
                Ok(fixture("reject_ping", &log))
            })
            .unwrap_err();

        assert_eq!(error.to_string(), "ping recusado");
        assert!(host.inner.lock().unwrap().is_none());
        assert_eq!(fs::read_to_string(log).unwrap(), "ping\n");

        let log = dir.path().join("ready");
        let result = host
            .call_with("execute", json!({}), Some(TIMEOUT), || Ok(fixture("ready", &log)))
            .unwrap();
        assert_eq!(result, "execute");
        assert_eq!(fs::read_to_string(log).unwrap(), "ping\nexecute\n");
    }

    #[test]
    fn crash_fails_without_replay_and_stale_cleanup_leaves_replacement_running() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("crash");
        let host = DriverHost::new(None);
        let old = host.ensure_started(|| Ok(fixture("crash", &log))).unwrap();

        let error = host
            .call_with("execute", json!({}), Some(TIMEOUT), || {
                panic!("consulta repetida")
            })
            .unwrap_err();

        assert_eq!(error.to_string(), host_closed().to_string());
        assert_eq!(fs::read_to_string(log).unwrap(), "ping\nexecute\n");
        assert!(!host.is_running());

        let log = dir.path().join("ready");
        let current = host.ensure_started(|| Ok(fixture("ready", &log))).unwrap();
        host.kill_process(&old);
        assert!(host
            .raw_request(&old, "execute", json!({}), Some(TIMEOUT))
            .is_err());
        assert_eq!(
            host.raw_request(&current, "listSessions", json!({}), Some(TIMEOUT))
                .unwrap(),
            "listSessions"
        );
        assert_eq!(fs::read_to_string(log).unwrap(), "ping\nlistSessions\n");
    }

    #[test]
    fn timeout_abandons_the_request_and_keeps_the_host() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("slow");
        let host = DriverHost::new(None);
        let error = host
            .call_with(
                "execute",
                json!({}),
                Some(Duration::from_millis(200)),
                || Ok(fixture("slow", &log)),
            )
            .unwrap_err();

        assert_eq!(error.to_string(), "O host de drivers não respondeu a tempo.");
        assert!(host.is_running());
        assert_eq!(
            host.call("listSessions", json!({}), Duration::from_secs(5))
                .unwrap(),
            "listSessions"
        );
        assert_eq!(
            fs::read_to_string(log).unwrap(),
            "ping\nexecute\nlistSessions\n"
        );
    }

    fn fixture(mode: &str, log: &Path) -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "driver_host::tests::isolated_host_process",
                "--ignored",
                "--nocapture",
                "--quiet",
            ])
            .env("GIDEON_TEST_HOST_MODE", mode)
            .env("GIDEON_TEST_HOST_LOG", log);
        command
    }

    #[test]
    #[ignore = "executado apenas como subprocesso dos testes do host"]
    fn isolated_host_process() {
        let (Ok(mode), Some(path)) = (
            std::env::var("GIDEON_TEST_HOST_MODE"),
            std::env::var_os("GIDEON_TEST_HOST_LOG"),
        ) else {
            return;
        };
        let mut log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();

        for line in std::io::stdin().lock().lines() {
            let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
            let id = &request["id"];
            let method = request["method"].as_str().unwrap();
            writeln!(log, "{method}").unwrap();
            if mode == "crash" && method == "execute" {
                return;
            }
            if mode == "slow" && method == "execute" {
                thread::sleep(Duration::from_millis(800));
            }
            let reply = if mode == "reject_ping" && method == "ping" {
                json!({"id": id, "ok": false, "error": {"message": "ping recusado"}})
            } else {
                json!({"id": id, "ok": true, "result": method})
            };
            println!("{reply}");
        }
    }

    #[cfg(all(windows, target_pointer_width = "64"))]
    #[test]
    fn closing_the_job_stops_the_driver_host_child() {
        use std::os::windows::io::AsRawHandle;

        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn CloseHandle(handle: *mut core::ffi::c_void) -> i32;
        }

        let mut child = Command::new("powershell")
            .args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"])
            .spawn()
            .unwrap();
        let job = create_kill_on_close_job().expect("job do host");
        let assigned = unsafe { assign_process_to_job(job as *mut _, child.as_raw_handle() as *mut _) };
        assert!(assigned, "o processo de teste não entrou no job");
        unsafe { CloseHandle(job as *mut _) };

        let started = std::time::Instant::now();
        loop {
            if child.try_wait().unwrap().is_some() {
                return;
            }
            if started.elapsed() > Duration::from_secs(5) {
                let _ = child.kill();
                let _ = child.wait();
                panic!("o filho continuou depois que o job fechou");
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
}
