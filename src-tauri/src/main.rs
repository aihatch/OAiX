#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use futures_util::{SinkExt, StreamExt};
use hmac::{Hmac, Mac};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::TcpListener as StdTcpListener;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::path::BaseDirectory;
use tauri::{Emitter, Manager};
use tokio::net::TcpStream;
use tokio::process::Command as TokioCommand;
use tokio::sync::mpsc;
use tokio_tungstenite::accept_async;
use tokio_tungstenite::tungstenite::Message;

type HmacSha256 = Hmac<Sha256>;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentEndpoint {
    base_url: String,
    token: String,
}

struct AppState {
    endpoint: Mutex<Option<AgentEndpoint>>,
    child: Mutex<Option<Child>>,
    outbound: Mutex<Option<mpsc::UnboundedSender<String>>>,
    secret: String,
}

fn repo_root() -> PathBuf {
    if let Ok(path) = std::env::var("OAiX_REPO_ROOT") {
        return PathBuf::from(path);
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("src-tauri should have a parent directory")
        .to_path_buf()
}

fn runtime_root_path() -> PathBuf {
    if let Ok(path) = std::env::var("OAiX_RUNTIME_ROOT") {
        if !path.trim().is_empty() {
            return PathBuf::from(path.trim());
        }
    }
    if cfg!(target_os = "macos") {
        return home_dir()
            .join("Library")
            .join("Application Support")
            .join("OAiX")
            .join("runtime");
    }
    if cfg!(target_os = "windows") {
        let base = std::env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home_dir().join("AppData").join("Roaming"));
        return base.join("OAiX").join("runtime");
    }
    let base = std::env::var("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_dir().join(".local").join("share"));
    base.join("OAiX").join("runtime")
}

/// macOS 会把桌面、文稿等目录纳入 TCC 隐私保护。构建阶段已经用
/// scripts/prepare-runtime.mjs 把引擎和依赖放到平台数据目录，
/// 这里只校验并返回该目录，避免 App 启动时再去读受保护的源码目录。
fn prepare_runtime() -> Result<PathBuf, String> {
    if let Ok(path) = std::env::var("OAiX_RUNTIME_ROOT") {
        return Ok(PathBuf::from(path));
    }
    let target = runtime_root_path();
    let entry = target
        .join("server")
        .join("src")
        .join("desktop")
        .join("entry.ts");
    let bundled = target.join("server").join("dist").join("entry.mjs");
    if (entry.is_file() || bundled.is_file()) && target.join("node_modules").is_dir() {
        return Ok(target);
    }
    Err(format!(
        "本地引擎尚未准备，请在项目根执行 npm run prepare:runtime（目标：{}）",
        target.to_string_lossy()
    ))
}

fn runtime_marker(root: &Path) -> Option<String> {
    fs::read_to_string(root.join(".oaix-runtime.json")).ok()
}

fn runtime_is_ready(root: &Path) -> bool {
    // 音视频引擎不再随包，改由技能中心按需安装，因此不再参与就绪判定。
    // 安装包用构建期打好的 dist/entry.mjs，开发机上的运行时仍是 TS 源码。
    let entry_ready = root.join("server").join("dist").join("entry.mjs").is_file()
        || root
            .join("server")
            .join("src")
            .join("desktop")
            .join("entry.ts")
            .is_file();

    entry_ready && root.join("node_modules").is_dir()
}

fn copy_tree(source: &Path, target: &Path) -> std::io::Result<()> {
    fs::create_dir_all(target)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let from = entry.path();
        let to = target.join(entry.file_name());
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            copy_tree(&from, &to)?;
        } else if file_type.is_file() {
            let permissions = entry.metadata()?.permissions();
            fs::copy(&from, &to)?;
            fs::set_permissions(&to, permissions)?;
        }
    }
    Ok(())
}

/// 安装包里 node / node_modules 是只读的大件（约 230MB），
/// 复制一份到用户目录会让安装占用翻倍、首次启动还要等复制完成。
/// 这里只把可写的 server 与清单镜像过去，其余用链接直接复用安装包内的副本。
#[cfg(unix)]
fn link_entry(source: &Path, target: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(source, target)
}

#[cfg(windows)]
fn link_entry(source: &Path, target: &Path) -> std::io::Result<()> {
    // 普通用户没有创建符号链接的权限，Windows 上沿用复制，行为与旧版一致。
    if source.is_dir() {
        copy_tree(source, target)
    } else {
        fs::copy(source, target).map(|_| ())
    }
}

/// 安装包的运行时分两类：`server/` 与清单需要可写（data、.env），
/// 引擎依赖（node、node_modules）只读，链接过去即可。
fn mirror_runtime(source: &Path, target: &Path) -> std::io::Result<()> {
    fs::create_dir_all(target)?;
    for name in ["server", "package.json", "package-lock.json", "tsconfig.json", "tsconfig.server.json", ".oaix-runtime.json"] {
        let from = source.join(name);
        if !from.exists() {
            continue;
        }
        let to = target.join(name);
        if from.is_dir() {
            copy_tree(&from, &to)?;
        } else {
            fs::copy(&from, &to)?;
        }
    }
    for name in ["node", "node_modules"] {
        let from = source.join(name);
        if !from.exists() {
            continue;
        }
        link_entry(&from, &target.join(name))?;
    }
    Ok(())
}

/// 发布包不依赖构建机之外的源码或系统 Node：运行时放在 resources/runtime，
/// 首次启动复制到用户数据目录；升级时按内部标记判断是否需要重新复制。
fn ensure_runtime(app: &tauri::AppHandle) -> Option<PathBuf> {
    let target = runtime_root_path();
    let source = app
        .path()
        .resolve("resources/runtime", BaseDirectory::Resource)
        .ok()?;
    let source_marker = runtime_marker(&source);
    if runtime_is_ready(&target) {
        // 安装包升级后运行时必须刷新；开发构建没有标记时沿用已有目录。
        match (&source_marker, runtime_marker(&target)) {
            (None, _) => return Some(target),
            (Some(bundled), Some(installed)) if bundled == &installed => return Some(target),
            _ => {}
        }
    }
    if !runtime_is_ready(&source) {
        return if runtime_is_ready(&target) {
            Some(target)
        } else {
            None
        };
    }
    // 刷新运行时不能删掉用户数据：server/data 不在安装包内，先移到同级备份，
    // 复制成功后再放回；复制失败也把备份还原，避免会话和设置丢失。
    let data = target.join("server").join("data");
    let had_data = data.is_dir();
    let backup = target.parent().map(|parent| {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_millis())
            .unwrap_or(0);
        parent.join(format!("oaix-data-backup-{stamp}"))
    });
    if had_data {
        let Some(backup) = backup.as_ref() else {
            return Some(target);
        };
        if fs::rename(&data, backup).is_err() {
            return Some(target);
        }
    }
    let _ = fs::remove_dir_all(&target);
    if let Some(parent) = target.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let copied = mirror_runtime(&source, &target);
    let ready = copied.is_ok() && runtime_is_ready(&target);
    if ready {
        if let Some(backup) = backup.as_ref().filter(|_| had_data) {
            let _ = fs::create_dir_all(target.join("server"));
            if fs::rename(backup, &data).is_err() {
                eprintln!("[oaix] failed to restore user data from {}", backup.to_string_lossy());
            }
        }
        println!("[oaix] bundled runtime copied to {}", target.to_string_lossy());
        Some(target)
    } else {
        if let Some(backup) = backup.as_ref().filter(|_| had_data) {
            let _ = fs::create_dir_all(target.join("server"));
            let _ = fs::rename(backup, &data);
        }
        if let Err(err) = copied {
            eprintln!("[oaix] failed to copy bundled runtime: {err}");
        }
        None
    }
}

fn node_bin() -> String {
    if let Ok(path) = std::env::var("OAiX_NODE_BIN") {
        return path;
    }
    // 发布包内置 node，优先使用随包复制的运行时；源码构建机再回落到系统 Node。
    // 从 Finder/LaunchAgent 启动时，进程可能继承到带沙箱限制的 node（例如本机
    // 已装的其它工作台自带运行时），读取工作区时会卡在目录权限上。
    #[cfg(target_os = "macos")]
    {
        let runtime_node = runtime_root_path().join("node");
        if runtime_node.is_file() {
            return runtime_node.to_string_lossy().to_string();
        }
        for candidate in ["/usr/local/bin/node", "/opt/homebrew/bin/node"] {
            if std::path::Path::new(candidate).is_file() {
                return candidate.to_string();
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        let runtime_node = runtime_root_path().join("node.exe");
        if runtime_node.is_file() {
            return runtime_node.to_string_lossy().to_string();
        }
        if let Ok(program_files) = std::env::var("ProgramFiles") {
            let candidate = PathBuf::from(program_files).join("nodejs").join("node.exe");
            if candidate.is_file() {
                return candidate.to_string_lossy().to_string();
            }
        }
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let runtime_node = runtime_root_path().join("node");
        if runtime_node.is_file() {
            return runtime_node.to_string_lossy().to_string();
        }
        for candidate in ["/usr/bin/node", "/usr/local/bin/node"] {
            if std::path::Path::new(candidate).is_file() {
                return candidate.to_string();
            }
        }
    }
    "node".to_string()
}

fn home_dir() -> PathBuf {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn expand_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return home_dir();
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return home_dir().join(rest);
    }
    PathBuf::from(trimmed)
}

fn normalize_path(path: &Path) -> String {
    let resolved = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let mut text = resolved.to_string_lossy().replace('\\', "/").to_lowercase();
    if let Some(stripped) = text.strip_prefix("//?/") {
        text = stripped.to_string();
    }
    text
}

fn redline_path(path: &Path) -> Option<String> {
    const UNIX: &[&str] = &[
        "/etc",
        "/system",
        "/usr",
        "/bin",
        "/sbin",
        "/dev",
        "/private/etc",
        "/private/var/db",
        "/var/db",
        "/library/keychains",
    ];
    const WINDOWS: &[&str] = &["c:/windows", "c:/program files/oaix-protected"];

    let normalized = normalize_path(path);
    for prefix in UNIX {
        if normalized == *prefix || normalized.starts_with(&format!("{prefix}/")) {
            return Some(format!("R4 红线：系统目录禁止访问（{prefix}）"));
        }
    }
    for prefix in WINDOWS {
        if normalized == *prefix || normalized.starts_with(&format!("{prefix}/")) {
            return Some(format!("R4 红线：系统目录禁止访问（{prefix}）"));
        }
    }

    let home = normalize_path(&home_dir());
    let sensitive = [
        "/.ssh",
        "/.gnupg",
        "/library/keychains",
        "/library/safari",
        "/appdata/roaming/mozilla",
        "/appdata/local/google/chrome",
        "/appdata/local/microsoft/credentials",
    ];
    for suffix in sensitive {
        let target = format!("{home}{suffix}");
        if normalized == target || normalized.starts_with(&format!("{target}/")) {
            return Some(format!("R4 红线：敏感目录禁止访问（{suffix}）"));
        }
    }

    None
}

fn guarded_path(raw: &Value) -> Result<PathBuf, String> {
    let text = raw
        .get("path")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if text.is_empty() {
        return Err("缺少 path".to_string());
    }
    if text.contains('\0') {
        return Err("路径包含非法字符".to_string());
    }

    let path = expand_path(text);
    if !path.exists() {
        return Err(format!("路径不存在：{}", path.display()));
    }
    if let Some(reason) = redline_path(&path) {
        return Err(reason);
    }
    path.canonicalize()
        .map_err(|err| format!("路径无法解析：{err}"))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

/// grant 验签：工具、参数哈希、风险、过期时间、HMAC 任一不符都拒绝。
fn verify_grant(
    grant: &Value,
    secret: &str,
    tool: &str,
    risk: &str,
    params_json: &str,
) -> Result<String, String> {
    let id = grant
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or("grant 缺少 id")?;
    let grant_tool = grant
        .get("tool")
        .and_then(|v| v.as_str())
        .ok_or("grant 缺少 tool")?;
    let grant_risk = grant
        .get("risk")
        .and_then(|v| v.as_str())
        .ok_or("grant 缺少 risk")?;
    let params_hash = grant
        .get("paramsHash")
        .and_then(|v| v.as_str())
        .ok_or("grant 缺少 paramsHash")?;
    let expires_at = grant
        .get("expiresAt")
        .and_then(|v| v.as_u64())
        .ok_or("grant 缺少 expiresAt")?;
    let signature = grant
        .get("hmac")
        .and_then(|v| v.as_str())
        .ok_or("grant 缺少 hmac")?;

    if grant_tool != tool {
        return Err("grant 工具不匹配".to_string());
    }
    if grant_risk != risk {
        return Err("grant 风险等级不匹配".to_string());
    }
    if risk == "R4" {
        return Err("R4 红线永不执行".to_string());
    }
    if !matches!(risk, "R0" | "R1" | "R2" | "R3") {
        return Err("未知风险等级".to_string());
    }
    if expires_at <= now_ms() {
        return Err("grant 已过期".to_string());
    }
    if params_hash != sha256_hex(params_json.as_bytes()) {
        return Err("grant 参数哈希不匹配".to_string());
    }

    let message = format!("{id}|{tool}|{params_hash}|{risk}|{expires_at}");
    let provided = hex::decode(signature).map_err(|_| "grant 签名格式无效".to_string())?;
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).map_err(|_| "会话密钥无效".to_string())?;
    mac.update(message.as_bytes());
    mac.verify_slice(&provided)
        .map_err(|_| "grant 签名无效".to_string())?;

    Ok(id.to_string())
}

fn fs_list(params: &Value) -> Result<Value, String> {
    let path = guarded_path(params)?;
    let mut entries = Vec::new();
    let mut truncated = false;

    for entry in fs::read_dir(&path).map_err(|err| format!("无法读取目录：{err}"))? {
        if entries.len() >= 500 {
            truncated = true;
            break;
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        let name = entry.file_name().to_string_lossy().to_string();
        let entry_path = entry.path();
        if redline_path(&entry_path).is_some() {
            continue;
        }

        let metadata = entry.metadata().ok();
        let is_dir = metadata.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let is_symlink = entry.file_type().map(|t| t.is_symlink()).unwrap_or(false);
        let size = metadata.as_ref().map(|m| m.len()).unwrap_or(0);
        let modified = metadata
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        entries.push(json!({
            "name": name,
            "path": entry_path.to_string_lossy(),
            "kind": if is_dir { "dir" } else if is_symlink { "symlink" } else { "file" },
            "size": size,
            "modified": modified,
        }));
    }

    entries.sort_by(|a, b| {
        let a_dir = a.get("kind").and_then(|v| v.as_str()) == Some("dir");
        let b_dir = b.get("kind").and_then(|v| v.as_str()) == Some("dir");
        b_dir
            .cmp(&a_dir)
            .then_with(|| a["name"].as_str().cmp(&b["name"].as_str()))
    });

    Ok(json!({
        "path": path.to_string_lossy(),
        "count": entries.len(),
        "truncated": truncated,
        "entries": entries,
    }))
}

fn fs_read(params: &Value) -> Result<Value, String> {
    let path = guarded_path(params)?;
    let max_bytes = params
        .get("maxBytes")
        .and_then(|v| v.as_u64())
        .unwrap_or(262_144)
        .clamp(1024, 1_048_576) as usize;

    let metadata = fs::metadata(&path).map_err(|err| format!("无法读取文件信息：{err}"))?;
    if metadata.is_dir() {
        return Err("目标是目录，请使用 list_directory".to_string());
    }

    let bytes = fs::read(&path).map_err(|err| format!("无法读取文件：{err}"))?;
    let truncated = bytes.len() > max_bytes;
    let slice = &bytes[..bytes.len().min(max_bytes)];

    if slice.iter().any(|b| *b == 0) {
        return Err("二进制文件暂不支持读取".to_string());
    }

    let content = std::str::from_utf8(slice)
        .map_err(|_| "文件不是有效的 UTF-8 文本".to_string())?
        .to_string();

    Ok(json!({
        "path": path.to_string_lossy(),
        "size": metadata.len(),
        "bytesRead": slice.len(),
        "truncated": truncated,
        "content": content,
    }))
}

fn system_info() -> Result<Value, String> {
    let current = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let username = std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_default();
    let hostname = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_default();
    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(0);

    Ok(json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "username": username,
        "hostname": hostname,
        "home": home_dir().to_string_lossy(),
        "cwd": current.to_string_lossy(),
        "cpuCount": cpus,
    }))
}

fn workspace_root() -> PathBuf {
    home_dir().join("OAiX-Workspace")
}

fn is_inside_workspace(root: &Path, path: &Path) -> bool {
    path == root || path.starts_with(root)
}

/// 判断路径是否位于允许的根目录内。
fn is_inside_path(root: &Path, path: &Path) -> bool {
    path == root || path.starts_with(root)
}

fn write_forbidden_path(path: &Path) -> Option<String> {
    let normalized = normalize_path(path);
    let home = normalize_path(&home_dir());
    let forbidden = [
        "/library",
        "/.ssh",
        "/.gnupg",
        "/.aws",
        "/.kube",
        "/.config",
        "/.docker",
    ];
    for suffix in forbidden {
        let target = format!("{home}{suffix}");
        if normalized == target || normalized.starts_with(&format!("{target}/")) {
            return Some(format!("敏感目录禁止写入：{suffix}"));
        }
    }
    if normalized.split('/').any(|part| part == ".oaix") {
        return Some("工作区备份目录不可写入".to_string());
    }
    None
}

/// 写入允许落在 OAiX 工作区或用户主目录内的项目；系统目录、敏感目录与备份目录拒绝。
/// 父目录必须存在，新增文件的最近祖先解析软链后仍须位于允许范围。
fn guarded_write_path(raw: &Value) -> Result<PathBuf, String> {
    let text = raw
        .get("path")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if text.is_empty() {
        return Err("缺少 path".to_string());
    }
    if text.contains('\0') {
        return Err("路径包含非法字符".to_string());
    }

    let root = workspace_root();
    let root_canon = if root.exists() {
        root.canonicalize()
            .map_err(|err| format!("工作区无法解析：{err}"))?
    } else {
        fs::create_dir_all(&root).map_err(|err| format!("无法创建工作区：{err}"))?;
        root.canonicalize()
            .map_err(|err| format!("工作区无法解析：{err}"))?
    };
    let home = home_dir();
    let home_canon = home
        .canonicalize()
        .unwrap_or_else(|_| home.clone());

    let requested = if text.starts_with("~/") || text.starts_with("~\\") {
        home_dir().join(&text[2..])
    } else if Path::new(text).is_absolute() {
        PathBuf::from(text)
    } else {
        root_canon.join(text)
    };

    if requested
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("路径不能包含 ..".to_string());
    }

    if requested.exists() {
        if requested.is_dir() {
            return Err("目标是目录，不能写入文件".to_string());
        }
        let canon = requested
            .canonicalize()
            .map_err(|err| format!("路径无法解析：{err}"))?;
        if !is_inside_workspace(&root_canon, &canon) && !is_inside_path(&home_canon, &canon) {
            return Err("只允许写入用户主目录内的项目目录".to_string());
        }
        if let Some(reason) = redline_path(&canon) {
            return Err(reason);
        }
        if let Some(reason) = write_forbidden_path(&canon) {
            return Err(reason);
        }
        return Ok(canon);
    }

    let parent = requested.parent().ok_or("路径缺少父目录")?;
    let mut ancestor = parent;
    while !ancestor.exists() {
        ancestor = ancestor.parent().ok_or("路径缺少已存在的父目录")?;
    }
    let ancestor_canon = ancestor
        .canonicalize()
        .map_err(|err| format!("父目录无法解析：{err}"))?;
    if !is_inside_workspace(&root_canon, &ancestor_canon) && !is_inside_path(&home_canon, &ancestor_canon)
    {
        return Err("只允许写入用户主目录内的项目目录".to_string());
    }
    let name = requested.file_name().ok_or("文件名无效")?;
    if name.is_empty() {
        return Err("文件名无效".to_string());
    }
    if let Some(reason) = redline_path(&requested) {
        return Err(reason);
    }
    if let Some(reason) = write_forbidden_path(&requested) {
        return Err(reason);
    }
    Ok(requested.to_path_buf())
}

fn fs_write(params: &Value) -> Result<Value, String> {
    let path = guarded_write_path(params)?;
    let content = params
        .get("content")
        .and_then(|v| v.as_str())
        .ok_or("缺少 content")?;
    let bytes = content.as_bytes();
    if bytes.len() > 1_048_576 {
        return Err("单次写入不能超过 1 MB".to_string());
    }

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("无法创建目录：{err}"))?;
    }

    let mut backup: Option<String> = None;
    if path.exists() {
        let backup_dir = workspace_root().join(".oaix").join("backups");
        fs::create_dir_all(&backup_dir).map_err(|err| format!("无法创建备份目录：{err}"))?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "file".to_string());
        let stamp = now_ms();
        let backup_name = format!("{stamp}-{name}");
        let target = backup_dir.join(&backup_name);
        let relative = if let Ok(value) = path.strip_prefix(workspace_root()) {
            value.to_string_lossy().replace('\\', "/")
        } else if let Ok(value) = path.strip_prefix(home_dir()) {
            format!("~/{}", value.to_string_lossy().replace('\\', "/"))
        } else {
            name.clone()
        };
        fs::copy(&path, &target).map_err(|err| format!("覆盖前备份失败：{err}"))?;
        let meta_dir = backup_dir.join(".meta");
        fs::create_dir_all(&meta_dir).map_err(|err| format!("无法创建备份索引目录：{err}"))?;
        let size = fs::metadata(&path).map(|item| item.len()).unwrap_or(0);
        let meta = json!({
            "id": backup_name,
            "path": relative,
            "createdAt": stamp,
            "size": size
        });
        fs::write(
            meta_dir.join(format!("{backup_name}.json")),
            serde_json::to_vec(&meta).map_err(|err| format!("无法写入备份索引：{err}"))?,
        )
        .map_err(|err| format!("无法写入备份索引：{err}"))?;
        backup = Some(target.to_string_lossy().to_string());
    }

    fs::write(&path, bytes).map_err(|err| format!("写入失败：{err}"))?;
    Ok(json!({
        "path": path.to_string_lossy(),
        "bytesWritten": bytes.len(),
        "backup": backup,
        "workspace": workspace_root().to_string_lossy(),
    }))
}

fn command_redline(command: &str) -> Option<String> {
    const DENY: &[&str] = &[
        "rm -rf /",
        "rm -rf ~",
        "rm -rf $home",
        "sudo",
        "mkfs",
        "dd if=",
        "diskutil erase",
        "shutdown",
        "reboot",
        "bcdedit",
        "cipher /w",
        "reg delete",
        "format c:",
        "del /f /s /q c:",
        ":(){",
    ];
    const PATH_DENY: &[&str] = &[
        "/etc",
        "/usr",
        "/system",
        "/bin",
        "/sbin",
        "/dev",
        "/private/etc",
        "/var/db",
        "/library/keychains",
        "/.ssh",
        "/.gnupg",
        "c:\\windows",
    ];
    let lower = command.to_lowercase();
    for pattern in DENY {
        if lower.contains(pattern) {
            return Some(format!("命令命中红线：{pattern}"));
        }
    }
    for pattern in PATH_DENY {
        if lower.contains(pattern) {
            return Some(format!("命令访问了红线路径：{pattern}"));
        }
    }
    None
}

async fn shell_exec(params: &Value) -> Result<Value, String> {
    let command = params
        .get("command")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if command.is_empty() {
        return Err("缺少 command".to_string());
    }
    if command.len() > 8_192 {
        return Err("命令过长".to_string());
    }
    if let Some(reason) = command_redline(&command) {
        return Err(reason);
    }

    let cwd_text = params
        .get("cwd")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let cwd = if cwd_text.is_empty() {
        home_dir()
    } else {
        guarded_path(&json!({ "path": cwd_text }))?
    };

    let mut process = if cfg!(windows) {
        let mut cmd = TokioCommand::new("cmd");
        cmd.arg("/C").arg(&command);
        cmd
    } else {
        let mut cmd = TokioCommand::new("sh");
        cmd.arg("-c").arg(&command);
        cmd
    };
    process
        .current_dir(&cwd)
        .kill_on_drop(true)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let output = tokio::time::timeout(Duration::from_secs(15), process.output())
        .await
        .map_err(|_| "命令执行超时（15 秒），已终止".to_string())?
        .map_err(|err| format!("命令启动失败：{err}"))?;

    let max = 200_000usize;
    let stdout_all = output.stdout;
    let stderr_all = output.stderr;
    let stdout_cut = stdout_all.len() > max;
    let stderr_cut = stderr_all.len() > max;
    let stdout = String::from_utf8_lossy(&stdout_all[..stdout_all.len().min(max)]).to_string();
    let stderr = String::from_utf8_lossy(&stderr_all[..stderr_all.len().min(max)]).to_string();

    Ok(json!({
        "command": command,
        "cwd": cwd.to_string_lossy(),
        "exitCode": output.status.code(),
        "stdout": stdout,
        "stderr": stderr,
        "truncated": stdout_cut || stderr_cut,
    }))
}

fn execute_capability(tool: &str, params: &Value) -> Result<Value, String> {
    match tool {
        "fs.list" => fs_list(params),
        "fs.read" => fs_read(params),
        "fs.write" => fs_write(params),
        "system.info" => system_info(),
        other => Err(format!("未知本机能力：{other}")),
    }
}

async fn execute_capability_async(tool: &str, params: &Value) -> Result<Value, String> {
    match tool {
        "shell.exec" => shell_exec(params).await,
        other => execute_capability(other, params),
    }
}

/// 回环 WebSocket 网关：只接受带 session token 的 hello 帧。
async fn handle_gateway(app: tauri::AppHandle, stream: TcpStream, token: String) {
    let mut ws = match accept_async(stream).await {
        Ok(ws) => ws,
        Err(_) => return,
    };

    let first = tokio::time::timeout(Duration::from_secs(10), ws.next()).await;
    let message = match first {
        Ok(Some(Ok(message))) => message,
        _ => return,
    };

    let text = message.to_text().unwrap_or("");
    let hello: Value = serde_json::from_str(text).unwrap_or_default();
    let token_ok = hello.get("token").and_then(|v| v.as_str()) == Some(token.as_str());
    if hello.get("type").and_then(|v| v.as_str()) != Some("hello") || !token_ok {
        let _ = ws.close(None).await;
        return;
    }

    let _ = ws.send(Message::Text("{\"type\":\"hello.ok\"}".into())).await;
    let (mut sink, mut stream) = ws.split();

    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    {
        let state = app.state::<AppState>();
        *state.outbound.lock().unwrap() = Some(tx);
    }

    loop {
        tokio::select! {
            outgoing = rx.recv() => {
                match outgoing {
                    Some(text) => {
                        if sink.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                }
            }
            incoming = stream.next() => {
                match incoming {
                    Some(Ok(message)) => {
                        if message.is_close() {
                            break;
                        }
                        let text = match message.to_text() {
                            Ok(text) => text,
                            Err(_) => continue,
                        };
                        let value: Value = match serde_json::from_str(text) {
                            Ok(value) => value,
                            Err(_) => continue,
                        };

                        if value.get("type").and_then(|v| v.as_str()) == Some("capability.invoke") {
                            let id = value.get("id").and_then(|v| v.as_str()).unwrap_or("");
                            let tool = value.get("tool").and_then(|v| v.as_str()).unwrap_or("");
                            let grant = value.get("grant").cloned().unwrap_or(Value::Null);
                            let params_json = grant
                                .get("paramsJson")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let risk = grant
                                .get("risk")
                                .and_then(|v| v.as_str())
                                .unwrap_or("R4");

                            let secret = app.state::<AppState>().secret.clone();
                            let result: Result<Value, String> = async {
                                verify_grant(&grant, &secret, tool, risk, params_json)?;
                                let params: Value = serde_json::from_str(params_json)
                                    .map_err(|_| "参数不是合法 JSON".to_string())?;
                                execute_capability_async(tool, &params).await
                            }
                            .await;

                            let reply = match result {
                                Ok(result) => json!({
                                    "type": "capability.result",
                                    "id": id,
                                    "ok": true,
                                    "result": result,
                                }),
                                Err(error) => json!({
                                    "type": "capability.result",
                                    "id": id,
                                    "ok": false,
                                    "error": error,
                                }),
                            };
                            let _ = sink.send(Message::Text(reply.to_string().into())).await;
                        }
                    }
                    _ => break,
                }
            }
        }
    }

    if let Some(state) = app.try_state::<AppState>() {
        *state.outbound.lock().unwrap() = None;
    }
}

fn start_gateway(token: String, app: tauri::AppHandle) -> std::io::Result<u16> {
    let listener = StdTcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();

    tauri::async_runtime::spawn(async move {
        let listener = match tokio::net::TcpListener::from_std(listener) {
            Ok(listener) => listener,
            Err(_) => return,
        };
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    tauri::async_runtime::spawn(handle_gateway(
                        app.clone(),
                        stream,
                        token.clone(),
                    ));
                }
                Err(_) => break,
            }
        }
    });

    Ok(port)
}

/// 先发 SIGTERM 让 sidecar 清理开发任务子进程，再在超时后强制结束。
fn stop_sidecar(child: &mut Child) {
    #[cfg(unix)]
    {
        let pid = child.id().to_string();
        let _ = Command::new("kill").arg("-TERM").arg(&pid).status();
        let deadline = SystemTime::now() + Duration::from_millis(1800);
        while SystemTime::now() < deadline {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(60));
        }
    }
    #[cfg(windows)]
    {
        let pid = child.id().to_string();
        let _ = Command::new("taskkill")
            .args(["/PID", &pid, "/T", "/F"])
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// 拉起 Node sidecar：安装包里执行 server/dist/entry.mjs，源码运行时走 tsx
/// 端口经 stdout 的 OAiX_AGENT_READY 行回传，token 与 HMAC 密钥由 Rust 生成。
fn spawn_sidecar(app: tauri::AppHandle, token: String, secret: String, gateway_port: u16) {
    std::thread::spawn(move || {
        let root = match ensure_runtime(&app) {
            Some(root) => root,
            None => match prepare_runtime() {
                Ok(root) => root,
                Err(err) => {
                    eprintln!("[oaix] runtime mirror unavailable, falling back to repo: {err}");
                    repo_root()
                }
            },
        };
        let server_dir = root.join("server");

        // 安装包带的是构建期打好的单文件；源码运行时（开发机）仍走 tsx。
        let bundled = server_dir.join("dist").join("entry.mjs");
        let mut command = Command::new(node_bin());
        command.current_dir(&server_dir);
        if bundled.is_file() {
            command.arg(&bundled);
        } else {
            command.arg("--import").arg("tsx").arg("src/desktop/entry.ts");
        }
        command
            .env("OAiX_TOKEN", &token)
            .env("OAiX_HMAC_SECRET", &secret)
            .env("OAiX_SERVER_ROOT", &server_dir)
            .env(
                "OAiX_GATEWAY_URL",
                format!("ws://127.0.0.1:{}/agent", gateway_port),
            )
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());

        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(err) => {
                eprintln!("[oaix] failed to spawn agent sidecar: {err}");
                return;
            }
        };

        let stdout = child.stdout.take();
        if let Some(state) = app.try_state::<AppState>() {
            *state.child.lock().unwrap() = Some(child);
        } else {
            let _ = child.kill();
            return;
        }

        if let Some(stdout) = stdout {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(payload) = line.strip_prefix("OAiX_AGENT_READY ") {
                    if let Ok(value) = serde_json::from_str::<Value>(payload) {
                        if let Some(port) = value.get("port").and_then(|p| p.as_u64()) {
                            let endpoint = AgentEndpoint {
                                base_url: format!("http://127.0.0.1:{port}"),
                                token: token.clone(),
                            };
                            if let Some(state) = app.try_state::<AppState>() {
                                *state.endpoint.lock().unwrap() = Some(endpoint.clone());
                            }
                            let _ = app.emit("oaix://agent-ready", endpoint);
                            println!("[oaix] agent ready on 127.0.0.1:{port}");
                        }
                    }
                } else {
                    println!("[oaix-agent] {line}");
                }
            }
        }
    });
}

#[tauri::command]
fn agent_endpoint(state: tauri::State<'_, AppState>) -> Option<AgentEndpoint> {
    state.endpoint.lock().unwrap().clone()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AutostartStatus {
    supported: bool,
    enabled: bool,
    path: Option<String>,
    message: String,
}

fn current_application_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|err| format!("无法定位应用路径：{err}"))?;
    let exe = exe.canonicalize().unwrap_or(exe);
    if cfg!(target_os = "macos") {
        if let Some(bundle) = exe
            .ancestors()
            .find(|path| path.extension().and_then(|ext| ext.to_str()) == Some("app"))
        {
            return Ok(bundle.to_path_buf());
        }
    }
    Ok(exe)
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[cfg(target_os = "macos")]
fn autostart_file() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").map_err(|_| "无法读取 HOME".to_string())?;
    Ok(PathBuf::from(home)
        .join("Library")
        .join("LaunchAgents")
        .join("io.github.zxl20070701.oaix.plist"))
}

#[cfg(target_os = "macos")]
fn launchctl_uid() -> String {
    Command::new("/usr/bin/id")
        .arg("-u")
        .output()
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|value| value.trim().to_string())
        .unwrap_or_else(|| "501".to_string())
}

#[cfg(target_os = "macos")]
fn launchctl_bootout() {
    let uid = launchctl_uid();
    let target = format!("gui/{uid}/io.github.zxl20070701.oaix");
    let _ = Command::new("/bin/launchctl")
        .arg("bootout")
        .arg(target)
        .status();
}

#[cfg(target_os = "macos")]
fn write_autostart(enabled: bool) -> Result<(), String> {
    let file = autostart_file()?;
    if !enabled {
        launchctl_bootout();
        if file.exists() {
            fs::remove_file(&file).map_err(|err| format!("关闭开机自启动失败：{err}"))?;
        }
        return Ok(());
    }

    let app = current_application_path()?;
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("无法创建 LaunchAgents 目录：{err}"))?;
    }
    let app_text = xml_escape(&app.to_string_lossy());
    let plist = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>io.github.zxl20070701.oaix</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/open</string>
    <string>{app_text}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict>
</plist>
"#
    );
    fs::write(&file, plist).map_err(|err| format!("写入 LaunchAgent 失败：{err}"))?;

    // 只写入登录项，不立即 bootstrap：bootstrap 会触发 RunAtLoad，在用户打开开关的瞬间
    // 再启动一个 App。下一次登录时 launchd 会自动加载该 plist。
    launchctl_bootout();
    Ok(())
}

#[cfg(target_os = "macos")]
fn read_autostart() -> AutostartStatus {
    let file = match autostart_file() {
        Ok(file) => file,
        Err(message) => {
            return AutostartStatus {
                supported: true,
                enabled: false,
                path: None,
                message,
            }
        }
    };
    let app = current_application_path().ok();
    let app_text = app.as_ref().map(|path| xml_escape(&path.to_string_lossy()));
    let content = fs::read_to_string(&file).unwrap_or_default();
    let points_here = app_text
        .as_ref()
        .map(|text| content.contains(text))
        .unwrap_or(false);
    let enabled = file.exists() && points_here;
    let message = if enabled {
        format!(
            "登录后自动打开 OAiX{}",
            app.map(|path| format!("（{}）", path.to_string_lossy()))
                .unwrap_or_default()
        )
    } else if file.exists() {
        "启动项指向旧位置；重新开关可修复".to_string()
    } else {
        "未设置开机自启动".to_string()
    };
    AutostartStatus {
        supported: true,
        enabled,
        path: Some(file.to_string_lossy().to_string()),
        message,
    }
}

#[cfg(target_os = "windows")]
fn autostart_key() -> &'static str {
    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run"
}

#[cfg(target_os = "windows")]
fn write_autostart(enabled: bool) -> Result<(), String> {
    let key = autostart_key();
    let status = if enabled {
        let app = current_application_path()?;
        Command::new("reg")
            .args([
                "add",
                key,
                "/v",
                "OAiX",
                "/t",
                "REG_SZ",
                "/d",
                &format!("\"{}\"", app.to_string_lossy()),
                "/f",
            ])
            .status()
            .map_err(|err| format!("无法调用 reg：{err}"))?
    } else {
        Command::new("reg")
            .args(["delete", key, "/v", "OAiX", "/f"])
            .status()
            .map_err(|err| format!("无法调用 reg：{err}"))?
    };
    if status.success() {
        Ok(())
    } else {
        Err("系统启动项写入失败".to_string())
    }
}

#[cfg(target_os = "windows")]
fn read_autostart() -> AutostartStatus {
    let key = autostart_key();
    let enabled = Command::new("reg")
        .args(["query", key, "/v", "OAiX"])
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false);
    AutostartStatus {
        supported: true,
        enabled,
        path: None,
        message: if enabled {
            "登录后自动打开 OAiX".to_string()
        } else {
            "未设置开机自启动".to_string()
        },
    }
}

#[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
fn autostart_file() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").map_err(|_| "无法读取 HOME".to_string())?;
    Ok(PathBuf::from(home)
        .join(".config")
        .join("autostart")
        .join("oaix.desktop"))
}

#[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
fn write_autostart(enabled: bool) -> Result<(), String> {
    let file = autostart_file()?;
    if !enabled {
        if file.exists() {
            fs::remove_file(&file).map_err(|err| format!("关闭开机自启动失败：{err}"))?;
        }
        return Ok(());
    }
    let app = current_application_path()?;
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("无法创建 autostart 目录：{err}"))?;
    }
    let content = format!(
        "[Desktop Entry]\nType=Application\nName=OAiX\nExec=\"{}\"\nTerminal=false\nX-GNOME-Autostart-enabled=true\n",
        app.to_string_lossy()
    );
    fs::write(&file, content).map_err(|err| format!("写入 autostart 失败：{err}"))?;
    Ok(())
}

#[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
fn read_autostart() -> AutostartStatus {
    let file = match autostart_file() {
        Ok(file) => file,
        Err(message) => {
            return AutostartStatus {
                supported: true,
                enabled: false,
                path: None,
                message,
            }
        }
    };
    AutostartStatus {
        supported: true,
        enabled: file.exists(),
        path: Some(file.to_string_lossy().to_string()),
        message: if file.exists() {
            "登录后自动打开 OAiX".to_string()
        } else {
            "未设置开机自启动".to_string()
        },
    }
}

#[tauri::command]
fn autostart_status() -> AutostartStatus {
    read_autostart()
}

#[tauri::command]
fn set_autostart(enabled: bool) -> Result<AutostartStatus, String> {
    write_autostart(enabled)?;
    Ok(read_autostart())
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") || trimmed.len() > 2048 {
        return Err("只允许打开 https 链接".to_string());
    }
    if cfg!(target_os = "macos") {
        Command::new("/usr/bin/open")
            .arg(trimmed)
            .status()
            .map_err(|err| format!("打开链接失败：{err}"))?;
    } else if cfg!(target_os = "windows") {
        Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .status()
            .map_err(|err| format!("打开链接失败：{err}"))?;
    } else {
        Command::new("xdg-open")
            .arg(trimmed)
            .status()
            .map_err(|err| format!("打开链接失败：{err}"))?;
    }
    Ok(())
}


/// UI 的确认结果直达 Rust，再经回环 WS 交给 Node 权限引擎。
#[tauri::command]
fn resolve_permission(
    state: tauri::State<'_, AppState>,
    id: String,
    decision: String,
    scope: Option<String>,
) -> Result<bool, String> {
    let payload = json!({
        "type": "permission.resolved",
        "id": id,
        "decision": decision,
        "scope": scope.unwrap_or_else(|| "once".to_string()),
    })
    .to_string();

    let outbound = state.outbound.lock().unwrap();
    match outbound.as_ref() {
        Some(tx) => tx
            .send(payload)
            .map(|_| true)
            .map_err(|_| "权限通道已断开".to_string()),
        None => Err("本地引擎尚未连接".to_string()),
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            agent_endpoint,
            resolve_permission,
            autostart_status,
            set_autostart,
            open_external
        ])
        .setup(|app| {
            // 仅调试构建允许固定 token，便于本地联调；发布构建每次随机。
            let token = if cfg!(debug_assertions) {
                std::env::var("OAiX_DEV_TOKEN")
                    .unwrap_or_else(|_| uuid::Uuid::new_v4().to_string())
            } else {
                uuid::Uuid::new_v4().to_string()
            };
            let secret = uuid::Uuid::new_v4().to_string();
            std::env::set_var("OAiX_HMAC_SECRET", &secret);

            app.manage(AppState {
                endpoint: Mutex::new(None),
                child: Mutex::new(None),
                outbound: Mutex::new(None),
                secret: secret.clone(),
            });

            let port = start_gateway(token.clone(), app.handle().clone())?;
            spawn_sidecar(app.handle().clone(), token, secret, port);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    if let Some(mut child) = state.child.lock().unwrap().take() {
                        stop_sidecar(&mut child);
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_system_paths() {
        assert!(redline_path(Path::new("/etc/passwd")).is_some());
        assert!(redline_path(Path::new("/usr/bin/env")).is_some());
    }

    #[test]
    fn blocks_ssh_directory() {
        let path = home_dir().join(".ssh").join("id_rsa");
        assert!(redline_path(&path).is_some());
    }

    #[test]
    fn allows_regular_documents_path() {
        let path = home_dir().join("Documents").join("notes.txt");
        assert!(redline_path(&path).is_none());
    }

    #[test]
    fn workspace_boundary_rejects_outside_paths() {
        let root = Path::new("/Users/example/OAiX-Workspace");
        assert!(is_inside_workspace(root, &root.join("notes.txt")));
        assert!(!is_inside_workspace(root, Path::new("/Users/example/Documents/notes.txt")));
        assert!(!is_inside_workspace(root, Path::new("/etc/passwd")));
    }

    #[test]
    fn command_redline_catches_destructive_patterns() {
        assert!(command_redline("sudo rm -rf /").is_some());
        assert!(command_redline("mkfs.ext4 /dev/sda").is_some());
        assert!(command_redline("DD IF=/dev/zero OF=/dev/sda").is_some());
        assert!(command_redline("cat /etc/hosts").is_some());
        assert!(command_redline("cp ~/.ssh/id_rsa /tmp/x").is_some());
        assert!(command_redline("echo hello").is_none());
    }
}
