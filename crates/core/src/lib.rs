pub mod geometry;
#[cfg(target_os = "macos")]
pub mod macos_code_sign;
pub mod presets;
pub mod settings;

pub const APP_NAME: &str = "LazyScreenRecorder";
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Sanitize a filename stem so path traversal or invalid OS characters cannot slip through.
pub fn sanitize_filename_stem(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let cleaned = cleaned.replace("..", "_");
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() || trimmed.chars().all(|c| c == '_') {
        "LazyScreenRecorder_Capture".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Generate a default timestamped filename stem (e.g. `Snip 2026-12-27 at 02.05.11`).
pub fn default_capture_stem(prefix: &str) -> String {
    let now = chrono::Local::now();
    sanitize_filename_stem(&format!(
        "{} {}",
        prefix,
        now.format("%Y-%m-%d at %H.%M.%S")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_traversal_and_illegal_chars() {
        assert_eq!(sanitize_filename_stem("../../etc/passwd"), "____etc_passwd");
        assert_eq!(
            sanitize_filename_stem("hello:world*?.png"),
            "hello_world__.png"
        );
        assert_eq!(
            sanitize_filename_stem("   ...  "),
            "LazyScreenRecorder_Capture"
        );
    }
}
