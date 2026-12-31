fn main() {
    // Remote pages (the BawtHub server's /avatar) may only call app commands
    // a capability grants, so declare them here to get allow-* permissions.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["set_mask", "diag", "start_drag", "start_resize", "quit", "get_servers", "set_server", "open_chat",
            "server_answers", "needs_frame", "needs_user", "hide_avatar", "avatar_hidden", "sign_in_here", "can_browser_sign_in", "browser_sign_in", "update_status", "check_update", "set_update_check", "skip_update", "install_update",
            "about_shown", "about_server_version", "about_notes",
            "control_ready", "control_open", "control_act", "control_shown", "control_start", "control_stop", "control_fit"]),
    ))
    .expect("tauri build");
}
