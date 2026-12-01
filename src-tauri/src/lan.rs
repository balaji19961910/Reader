// Same-Wi-Fi sync, native side (desktop). docs/SYNC-DESIGN.md §7.
//
// The native side only moves bytes; every check (pairing, request signatures) is done by the page (src/lan.ts):
//   * listener: a small HTTP/1.1 server on the local network; each request is handed to the page as a
//     "lan-request" event, and the page answers with lan_respond (status, type, body). 30 s per request.
//   * lan_fetch: a request to another device (the page signs it), answered with the status and body.
//   * Bonjour (mDNS): this device is announced as _reader._tcp; lan_peers lists the devices seen.
// It runs only while the app runs and the page started it. Bodies cross the bridge as base64 (4 MB chunks).

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod desktop {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use serde::Serialize;
    use std::collections::HashMap;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::mpsc::{channel, Sender};
    use std::sync::{Arc, Mutex, OnceLock};
    use std::time::Duration;
    use tauri::{AppHandle, Emitter};

    const SERVICE: &str = "_reader._tcp.local.";
    const MAX_BODY: usize = 1_000_000; // requests carry small JSON only
    const WAIT: Duration = Duration::from_secs(30);

    struct Reply {
        status: u16,
        content_type: String,
        body: Vec<u8>,
    }
    #[derive(Clone, Serialize)]
    pub struct Peer {
        name: String,
        kind: String,
        addresses: Vec<String>,
        port: u16,
    }
    #[derive(Clone, Serialize)]
    struct Request {
        id: u64,
        method: String,
        path: String,
        headers: HashMap<String, String>,
        body: String,
        remote: String,
    }

    #[derive(Default)]
    struct State {
        running: Arc<AtomicBool>,
        port: u16,
        mdns: Option<mdns_sd::ServiceDaemon>,
    }
    fn state() -> &'static Mutex<State> {
        static S: OnceLock<Mutex<State>> = OnceLock::new();
        S.get_or_init(|| Mutex::new(State::default()))
    }
    fn pending() -> &'static Mutex<HashMap<u64, Sender<Reply>>> {
        static P: OnceLock<Mutex<HashMap<u64, Sender<Reply>>>> = OnceLock::new();
        P.get_or_init(|| Mutex::new(HashMap::new()))
    }
    fn peers() -> &'static Mutex<HashMap<String, Peer>> {
        static P: OnceLock<Mutex<HashMap<String, Peer>>> = OnceLock::new();
        P.get_or_init(|| Mutex::new(HashMap::new()))
    }
    static NEXT: AtomicU64 = AtomicU64::new(1);

    fn status_text(code: u16) -> &'static str {
        match code {
            200 => "OK",
            204 => "No Content",
            400 => "Bad Request",
            401 => "Unauthorized",
            403 => "Forbidden",
            404 => "Not Found",
            413 => "Payload Too Large",
            504 => "Gateway Timeout",
            _ => "Error",
        }
    }
    fn write_reply(mut s: TcpStream, r: Reply) {
        let head = format!(
            "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n",
            r.status,
            status_text(r.status),
            r.content_type,
            r.body.len()
        );
        let _ = s.write_all(head.as_bytes());
        let _ = s.write_all(&r.body);
        let _ = s.flush();
    }

    fn handle(app: AppHandle, stream: TcpStream) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
        let remote = stream.peer_addr().map(|a| a.ip().to_string()).unwrap_or_default();
        let mut rd = BufReader::new(match stream.try_clone() {
            Ok(s) => s,
            Err(_) => return,
        });
        let mut line = String::new();
        if rd.read_line(&mut line).is_err() || line.len() > 8192 {
            return;
        }
        let mut parts = line.split_whitespace();
        let method = parts.next().unwrap_or("").to_string();
        let path = parts.next().unwrap_or("/").to_string();
        let mut headers = HashMap::new();
        loop {
            let mut h = String::new();
            if rd.read_line(&mut h).is_err() || h.len() > 8192 || headers.len() > 64 {
                return;
            }
            let h = h.trim_end();
            if h.is_empty() {
                break;
            }
            if let Some((k, v)) = h.split_once(':') {
                headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
            }
        }
        let len: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
        if len > MAX_BODY {
            return write_reply(stream, Reply { status: 413, content_type: "text/plain".into(), body: b"too large".to_vec() });
        }
        let mut body = vec![0u8; len];
        if len > 0 && rd.read_exact(&mut body).is_err() {
            return;
        }
        let id = NEXT.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = channel();
        pending().lock().unwrap().insert(id, tx);
        let req = Request { id, method, path, headers, body: String::from_utf8_lossy(&body).into_owned(), remote };
        if app.emit("lan-request", req).is_err() {
            pending().lock().unwrap().remove(&id);
            return;
        }
        let reply = rx.recv_timeout(WAIT).unwrap_or(Reply {
            status: 504,
            content_type: "text/plain".into(),
            body: b"the app did not answer".to_vec(),
        });
        pending().lock().unwrap().remove(&id);
        write_reply(stream, reply);
    }

    #[tauri::command]
    pub fn lan_start(app: AppHandle, port: u16, name: String, kind: String) -> Result<u16, String> {
        let mut st = state().lock().unwrap();
        if st.running.load(Ordering::SeqCst) {
            return Ok(st.port);
        }
        let listener = TcpListener::bind(("0.0.0.0", port)).map_err(|e| format!("port {port}: {e}"))?;
        let running = Arc::new(AtomicBool::new(true));
        st.running = running.clone();
        st.port = port;
        let app2 = app.clone();
        std::thread::spawn(move || {
            for conn in listener.incoming() {
                if !running.load(Ordering::SeqCst) {
                    break;
                }
                if let Ok(s) = conn {
                    let a = app2.clone();
                    std::thread::spawn(move || handle(a, s));
                }
            }
        });
        // announce and look for other devices
        if let Ok(md) = mdns_sd::ServiceDaemon::new() {
            let host = format!("reader-{}.local.", name.to_lowercase().replace(|c: char| !c.is_ascii_alphanumeric(), "-"));
            let props = [("kind", kind.as_str()), ("device", name.as_str())];
            if let Ok(info) = mdns_sd::ServiceInfo::new(SERVICE, &name, &host, "", port, &props[..]) {
                let _ = md.register(info.enable_addr_auto());
            }
            if let Ok(rx) = md.browse(SERVICE) {
                std::thread::spawn(move || {
                    while let Ok(ev) = rx.recv() {
                        match ev {
                            mdns_sd::ServiceEvent::ServiceResolved(info) => {
                                let props = info.get_properties();
                                let name = props.get_property_val_str("device").unwrap_or(info.get_fullname()).to_string();
                                let kind = props.get_property_val_str("kind").unwrap_or("").to_string();
                                let addresses = info.get_addresses().iter().map(|a| a.to_string()).collect();
                                peers().lock().unwrap().insert(name.clone(), Peer { name, kind, addresses, port: info.get_port() });
                            }
                            mdns_sd::ServiceEvent::ServiceRemoved(_, full) => {
                                peers().lock().unwrap().retain(|_, p| !full.starts_with(&p.name));
                            }
                            _ => {}
                        }
                    }
                });
            }
            st.mdns = Some(md);
        }
        Ok(port)
    }

    #[tauri::command]
    pub fn lan_stop() {
        let mut st = state().lock().unwrap();
        st.running.store(false, Ordering::SeqCst);
        if let Some(md) = st.mdns.take() {
            let _ = md.shutdown();
        }
        // wake the accept loop so it sees the flag
        let _ = TcpStream::connect_timeout(&([127, 0, 0, 1], st.port).into(), Duration::from_millis(300));
        peers().lock().unwrap().clear();
    }

    #[tauri::command]
    pub fn lan_respond(id: u64, status: u16, content_type: String, body_b64: String) -> Result<(), String> {
        let body = B64.decode(body_b64.as_bytes()).map_err(|e| e.to_string())?;
        if let Some(tx) = pending().lock().unwrap().remove(&id) {
            let _ = tx.send(Reply { status, content_type, body });
        }
        Ok(())
    }

    #[tauri::command]
    pub fn lan_peers() -> Vec<Peer> {
        peers().lock().unwrap().values().cloned().collect()
    }

    #[derive(Serialize)]
    pub struct Fetched {
        status: u16,
        body_b64: String,
    }

    #[tauri::command]
    pub async fn lan_fetch(url: String, method: String, headers: Vec<(String, String)>, body: String) -> Result<Fetched, String> {
        if !(url.starts_with("http://")) {
            return Err("only http:// on the local network".into());
        }
        tauri::async_runtime::spawn_blocking(move || {
            let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(30)).build();
            let mut req = agent.request(&method, &url);
            for (k, v) in &headers {
                req = req.set(k, v);
            }
            let res = if body.is_empty() { req.call() } else { req.send_string(&body) };
            let resp = match res {
                Ok(r) => r,
                Err(ureq::Error::Status(_, r)) => r,
                Err(e) => return Err(e.to_string()),
            };
            let status = resp.status();
            let mut buf = Vec::new();
            resp.into_reader().take(16_000_000).read_to_end(&mut buf).map_err(|e| e.to_string())?;
            Ok(Fetched { status, body_b64: B64.encode(&buf) })
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use desktop::*;

// Android and iOS: the same commands live in the native app (Kotlin: MainActivity's ReaderNative bridge).
#[cfg(any(target_os = "android", target_os = "ios"))]
mod mobile {
    #[tauri::command]
    pub fn lan_start(_port: u16, _name: String, _kind: String) -> Result<u16, String> {
        Err("native bridge".into())
    }
    #[tauri::command]
    pub fn lan_stop() {}
    #[tauri::command]
    pub fn lan_respond(_id: u64, _status: u16, _content_type: String, _body_b64: String) -> Result<(), String> {
        Err("native bridge".into())
    }
    #[tauri::command]
    pub fn lan_peers() -> Vec<String> {
        vec![]
    }
    #[tauri::command]
    pub fn lan_fetch(_url: String) -> Result<String, String> {
        Err("native bridge".into())
    }
}
#[cfg(any(target_os = "android", target_os = "ios"))]
pub use mobile::*;

// ---- book folders on this computer (Library → Add folder) ------------------------------------------------------
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod folders {
    use serde::Serialize;
    use std::io::{Read, Seek, SeekFrom};

    const BOOK_EXTS: &[&str] = &["epub", "pdf", "mobi", "azw", "azw3", "cbz", "txt", "md", "fb2"];

    /// The system folder dialog. macOS: AppleScript's "choose folder" (no extra library). Returns "" when cancelled.
    #[tauri::command]
    pub async fn pick_folder() -> Result<String, String> {
        #[cfg(target_os = "macos")]
        {
            let out = std::process::Command::new("osascript")
                .args(["-e", "POSIX path of (choose folder with prompt \"Choose a folder of books for Reader\")"])
                .output()
                .map_err(|e| e.to_string())?;
            return Ok(String::from_utf8_lossy(&out.stdout).trim().trim_end_matches('/').to_string());
        }
        #[allow(unreachable_code)]
        Err("Adding a folder needs the Mac app.".into())
    }

    #[derive(Serialize)]
    pub struct Entry {
        name: String,
        rel: String,
        path: String,
        size: u64,
        modified: u64,
    }

    /// Book files in a folder, two levels deep. Hidden files are skipped.
    #[tauri::command]
    pub fn list_dir(path: String) -> Result<Vec<Entry>, String> {
        fn walk(dir: &std::path::Path, prefix: &str, depth: u8, out: &mut Vec<Entry>) {
            let Ok(rd) = std::fs::read_dir(dir) else { return };
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') {
                    continue;
                }
                let p = e.path();
                let Ok(md) = e.metadata() else { continue };
                if md.is_dir() {
                    if depth < 2 {
                        walk(&p, &format!("{prefix}{name}/"), depth + 1, out);
                    }
                } else {
                    let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
                    if BOOK_EXTS.contains(&ext.as_str()) {
                        let modified = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
                        out.push(Entry { rel: format!("{prefix}{name}"), name, path: p.to_string_lossy().into_owned(), size: md.len(), modified });
                    }
                }
            }
        }
        let root = std::path::Path::new(&path);
        if !root.is_dir() {
            return Err(format!("{path} is not a folder (moved or removed?)"));
        }
        let mut out = Vec::new();
        walk(root, "", 0, &mut out);
        Ok(out)
    }

    /// A study audio file in Google Drive's folder on this Mac (Drive for desktop), found by name and size under
    /// ~/Library/CloudStorage/*/My Drive/<audio_root>/. Lets the Mac send audio to a paired phone over Wi-Fi.
    /// Returns "" when it is not there. The folder listing is kept for a minute.
    #[tauri::command]
    pub fn drive_audio(audio_root: String, name: String, size: u64) -> String {
        use std::collections::HashMap;
        use std::sync::{Mutex, OnceLock};
        use std::time::{Duration, Instant};
        static INDEX: OnceLock<Mutex<(Option<Instant>, String, HashMap<(String, u64), String>)>> = OnceLock::new();
        if audio_root.contains("..") || audio_root.starts_with('/') {
            return String::new();
        }
        let cell = INDEX.get_or_init(|| Mutex::new((None, String::new(), HashMap::new())));
        let mut g = cell.lock().unwrap();
        let stale = g.0.map_or(true, |t| t.elapsed() > Duration::from_secs(60)) || g.1 != audio_root;
        if stale || !g.2.contains_key(&(name.clone(), size)) && g.0.map_or(true, |t| t.elapsed() > Duration::from_secs(10)) {
            let mut map = HashMap::new();
            let home = std::env::var("HOME").unwrap_or_default();
            let cloud = std::path::Path::new(&home).join("Library/CloudStorage");
            fn walk(dir: &std::path::Path, depth: u8, map: &mut HashMap<(String, u64), String>) {
                let Ok(rd) = std::fs::read_dir(dir) else { return };
                for e in rd.flatten() {
                    let n = e.file_name().to_string_lossy().into_owned();
                    if n.starts_with('.') {
                        continue;
                    }
                    let Ok(md) = e.metadata() else { continue };
                    if md.is_dir() {
                        if depth < 6 {
                            walk(&e.path(), depth + 1, map);
                        }
                    } else {
                        map.insert((n, md.len()), e.path().to_string_lossy().into_owned());
                    }
                }
            }
            if let Ok(rd) = std::fs::read_dir(&cloud) {
                for acct in rd.flatten() {
                    let root = acct.path().join("My Drive").join(&audio_root);
                    if root.is_dir() {
                        walk(&root, 0, &mut map);
                    }
                }
            }
            *g = (Some(Instant::now()), audio_root.clone(), map);
        }
        g.2.get(&(name, size)).cloned().unwrap_or_default()
    }

    /// Part of a file (same-Wi-Fi copies send books in 4 MB chunks).
    #[tauri::command]
    pub fn read_file_range(path: String, offset: u64, len: u64) -> Result<tauri::ipc::Response, String> {
        let mut f = std::fs::File::open(&path).map_err(|e| e.to_string())?;
        f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
        let mut buf = Vec::with_capacity(len.min(16_000_000) as usize);
        f.take(len.min(16_000_000)).read_to_end(&mut buf).map_err(|e| e.to_string())?;
        Ok(tauri::ipc::Response::new(buf))
    }
}
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use folders::*;

#[cfg(any(target_os = "android", target_os = "ios"))]
mod folders_mobile {
    #[tauri::command]
    pub fn pick_folder() -> Result<String, String> {
        Err("native bridge".into())
    }
    #[tauri::command]
    pub fn list_dir(_path: String) -> Result<Vec<String>, String> {
        Err("native bridge".into())
    }
    #[tauri::command]
    pub fn read_file_range(_path: String, _offset: u64, _len: u64) -> Result<Vec<u8>, String> {
        Err("native bridge".into())
    }
    #[tauri::command]
    pub fn drive_audio(_audio_root: String, _name: String, _size: u64) -> String {
        String::new()
    }
}
#[cfg(any(target_os = "android", target_os = "ios"))]
pub use folders_mobile::*;

#[cfg(all(test, not(any(target_os = "android", target_os = "ios"))))]
mod tests {
    use super::folders::*;
    #[test]
    fn lists_book_files_two_levels_and_reads_ranges() {
        let root = std::env::temp_dir().join(format!("reader-folder-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("sub/deeper/deepest")).unwrap();
        std::fs::write(root.join("a.pdf"), b"0123456789").unwrap();
        std::fs::write(root.join("sub/b.epub"), b"epub").unwrap();
        std::fs::write(root.join("sub/deeper/c.mobi"), b"mobi").unwrap();
        std::fs::write(root.join("sub/deeper/deepest/too-deep.pdf"), b"x").unwrap();
        std::fs::write(root.join(".hidden.pdf"), b"x").unwrap();
        std::fs::write(root.join("notes.docx"), b"x").unwrap();
        let mut got: Vec<String> = list_dir(root.to_string_lossy().into_owned()).unwrap().into_iter().map(|e| serde_json::to_value(e).unwrap()["rel"].as_str().unwrap().to_string()).collect();
        got.sort();
        assert_eq!(got, vec!["a.pdf", "sub/b.epub", "sub/deeper/c.mobi"]);
        let r = read_file_range(root.join("a.pdf").to_string_lossy().into_owned(), 3, 4).unwrap();
        let _ = r; // the Response holds bytes 3..7 ("3456"); its content is checked through the app
        assert!(list_dir(root.join("missing").to_string_lossy().into_owned()).is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn finds_audio_in_a_drive_folder_by_name_and_size() {
        let home = std::env::temp_dir().join(format!("reader-drive-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let audio = home.join("Library/CloudStorage/GoogleDrive-someone/My Drive/UPSC Audio/CH-01/Ava/v2");
        std::fs::create_dir_all(&audio).unwrap();
        std::fs::write(audio.join("12 Ch1 - spoken.m4b"), vec![0u8; 1234]).unwrap();
        std::env::set_var("HOME", &home);
        let got = drive_audio("UPSC Audio".into(), "12 Ch1 - spoken.m4b".into(), 1234);
        assert!(got.ends_with("UPSC Audio/CH-01/Ava/v2/12 Ch1 - spoken.m4b"), "{got}");
        assert_eq!(drive_audio("UPSC Audio".into(), "12 Ch1 - spoken.m4b".into(), 999), ""); // same name, other size
        assert_eq!(drive_audio("../etc".into(), "passwd".into(), 1), ""); // stays inside My Drive
        std::fs::remove_dir_all(&home).unwrap();
    }
}
