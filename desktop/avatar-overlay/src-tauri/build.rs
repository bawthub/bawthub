fn main() {
    // Remote pages (the BawtHub server's /avatar) may only call app commands
    // a capability grants, so declare them here to get allow-* permissions.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["set_mask", "diag", "start_drag", "quit", "get_servers", "set_server", "open_chat",
            "server_answers", "update_status", "check_update", "set_update_check", "skip_update", "install_update"]),
    ))
    .expect("tauri build");
}
