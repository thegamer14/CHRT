#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::Engine as _;
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
async fn save_bytes(
    app: tauri::AppHandle,
    name: String,
    data: String,
) -> Result<Option<String>, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|error| format!("Could not decode the file: {error}"))?;

    let mut dialog = app.dialog().file().set_file_name(&name);
    if let Some(extension) = std::path::Path::new(&name)
        .extension()
        .and_then(|value| value.to_str())
    {
        let label = match extension.to_ascii_lowercase().as_str() {
            "zip" => "Song folder (zip)",
            "chart" => "Clone Hero chart",
            "ini" => "Song info",
            "mid" => "MIDI file",
            "txt" => "Text file",
            "png" => "Image",
            _ => "File",
        };
        dialog = dialog.add_filter(label, &[extension]);
    }

    let Some(picked) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let path = picked
        .as_path()
        .ok_or_else(|| "That location is not a local folder.".to_string())?
        .to_path_buf();
    std::fs::write(&path, &bytes).map_err(|error| format!("Could not write the file: {error}"))?;

    Ok(Some(path.display().to_string()))
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{path}"))
            .spawn()
            .map_err(|error| format!("Could not open Explorer: {error}"))?;
    }
    #[cfg(not(windows))]
    {
        let _ = path;
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![save_bytes, reveal_path])
        .run(tauri::generate_context!())
        .expect("error while running CHRT");
}
