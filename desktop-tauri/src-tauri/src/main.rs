#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;

#[derive(Serialize)]
struct ShardWriteResult {
    hash: String,
    size_bytes: usize,
    path: String,
}

fn mesh_vault_dir(app_data_dir: &PathBuf) -> PathBuf {
    let dir = app_data_dir.join("ekoflow-mesh-shards");
    let _ = fs::create_dir_all(&dir);
    dir
}

#[tauri::command]
fn store_encrypted_shard(app: tauri::AppHandle, expected_hash: String, data: Vec<u8>) -> Result<ShardWriteResult, String> {
    let mut hasher = Sha256::new();
    hasher.update(&data);
    let actual_hash = hex::encode(hasher.finalize());
    if !expected_hash.is_empty() && actual_hash != expected_hash {
        return Err("Shard SHA-256 mismatch".to_string());
    }
    let dir = mesh_vault_dir(&app.path().app_local_data_dir().map_err(|e| e.to_string())?);
    let file_path = dir.join(format!("{}.shard", actual_hash));
    fs::write(&file_path, &data).map_err(|e| e.to_string())?;
    Ok(ShardWriteResult {
        hash: actual_hash,
        size_bytes: data.len(),
        path: file_path.to_string_lossy().to_string(),
    })
}

#[tauri::command]
fn read_encrypted_shard(app: tauri::AppHandle, hash: String) -> Result<Vec<u8>, String> {
    let safe: String = hash.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    let dir = mesh_vault_dir(&app.path().app_local_data_dir().map_err(|e| e.to_string())?);
    let file_path = dir.join(format!("{}.shard", safe));
    fs::read(file_path).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_mesh_disk_usage(app: tauri::AppHandle) -> Result<u64, String> {
    let dir = mesh_vault_dir(&app.path().app_local_data_dir().map_err(|e| e.to_string())?);
    let mut total: u64 = 0;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                total += meta.len();
            }
        }
    }
    Ok(total)
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            store_encrypted_shard,
            read_encrypted_shard,
            get_mesh_disk_usage
        ])
        .run(tauri::generate_context!())
        .expect("error while running EkoFlow Desktop");
}
