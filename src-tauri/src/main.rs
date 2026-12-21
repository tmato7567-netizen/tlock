#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{Emitter, Manager, State};

/// Path of a .tlock file handed to us by the OS (double-click / file association),
/// waiting for the frontend to pick it up. Plaintext never touches disk here;
/// we only hand the still-encrypted bytes to the WebView in chunks.
struct PendingFile(Mutex<Option<PathBuf>>);

#[derive(Serialize)]
struct PendingInfo {
    name: String,
    size: u64,
}

fn find_tlock_arg(args: &[String]) -> Option<PathBuf> {
    args.iter().map(PathBuf::from).find(|p| {
        p.extension()
            .map(|e| e.eq_ignore_ascii_case("tlock"))
            .unwrap_or(false)
            && p.is_file()
    })
}

fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        out.push(TABLE[(b[0] >> 2) as usize] as char);
        out.push(TABLE[(((b[0] & 3) << 4) | (b[1] >> 4)) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(((b[1] & 15) << 2) | (b[2] >> 6)) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(b[2] & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[tauri::command]
fn pending_file_info(state: State<'_, PendingFile>) -> Option<PendingInfo> {
    let guard = state.0.lock().ok()?;
    let path = guard.as_ref()?;
    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    Some(PendingInfo {
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "file.tlock".to_string()),
        size,
    })
}

#[tauri::command]
fn read_pending_chunk(
    state: State<'_, PendingFile>,
    offset: u64,
    length: usize,
) -> Result<String, String> {
    let path = {
        let guard = state.0.lock().map_err(|_| "state locked".to_string())?;
        guard.clone().ok_or_else(|| "no pending file".to_string())?
    };
    let length = length.min(4 * 1024 * 1024);
    let mut file = File::open(&path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; length];
    let mut filled = 0;
    while filled < length {
        let n = file.read(&mut buf[filled..]).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        filled += n;
    }
    buf.truncate(filled);
    Ok(base64_encode(&buf))
}

#[tauri::command]
fn clear_pending_file(state: State<'_, PendingFile>) {
    if let Ok(mut guard) = state.0.lock() {
        *guard = None;
    }
}

fn main() {
    let initial: Vec<String> = std::env::args().collect();
    tauri::Builder::default()
        // Must be registered first: a second double-click while TLock is
        // already running forwards its argv here instead of opening a
        // second window.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(path) = find_tlock_arg(&args) {
                if let Ok(mut guard) = app.state::<PendingFile>().0.lock() {
                    *guard = Some(path);
                }
                let _ = app.emit("tlock-open-file", ());
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .manage(PendingFile(Mutex::new(find_tlock_arg(&initial))))
        .invoke_handler(tauri::generate_handler![
            pending_file_info,
            read_pending_chunk,
            clear_pending_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
