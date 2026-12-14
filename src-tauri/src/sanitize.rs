//! Security-focused sanitization and credential redaction helpers for OS telemetry.
//!
//! Process names, executable paths, and argv entries come from arbitrary local
//! processes and MUST be treated as untrusted input before display or SQLite storage.

const SENSITIVE_KEY_MARKERS: &[&str] = &[
    "password",
    "passwd",
    "secret",
    "token",
    "api_key",
    "apikey",
    "api-key",
    "auth",
    "bearer",
    "private_key",
    "private-key",
    "cookie",
    "session",
    "dsn",
    "connection_string",
    "access_key",
    "client_secret",
];

/// Strip control characters (including NUL, newlines, ANSI escapes) and bound length.
pub fn sanitize_os_string(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_chars));
    let mut chars = raw.chars().peekable();
    let mut count = 0usize;

    while let Some(ch) = chars.next() {
        // Strip ANSI escape sequences: ESC '[' ... final byte
        if ch == '\u{1b}' {
            if matches!(chars.peek(), Some('[')) {
                chars.next();
                for esc_ch in chars.by_ref() {
                    if ('@'..='~').contains(&esc_ch) {
                        break;
                    }
                }
            }
            continue;
        }

        if ch.is_control() {
            if matches!(ch, '\t' | '\n' | '\r')
                && !out.ends_with(' ')
                && !out.is_empty()
                && count < max_chars
            {
                out.push(' ');
                count += 1;
            }
            continue;
        }

        if count >= max_chars {
            break;
        }
        out.push(ch);
        count += 1;
    }

    out.trim().to_string()
}

fn contains_sensitive_marker(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    SENSITIVE_KEY_MARKERS.iter().any(|m| lower.contains(m))
}

/// Redact likely credentials from process command-line arguments so Sightglass
/// never displays or persists secrets passed via CLI flags into SQLite.
pub fn redact_cmdline(args: &[String], max_chars: usize) -> String {
    let mut redacted = Vec::with_capacity(args.len().min(16));
    let mut redact_next = false;

    for raw in args.iter().take(24) {
        let arg = sanitize_os_string(raw, 128);
        if arg.is_empty() {
            continue;
        }

        if redact_next {
            redacted.push("[REDACTED]".to_string());
            redact_next = false;
            continue;
        }

        // KEY=VALUE or --flag=VALUE
        if let Some((lhs, _rhs)) = arg.split_once('=') {
            if contains_sensitive_marker(lhs) {
                redacted.push(format!("{lhs}=[REDACTED]"));
                continue;
            }
        }

        // URL with embedded user:pass@host
        if (arg.starts_with("http://")
            || arg.starts_with("https://")
            || arg.starts_with("postgres://")
            || arg.starts_with("postgresql://")
            || arg.starts_with("mysql://")
            || arg.starts_with("redis://")
            || arg.starts_with("mongodb://"))
            && arg.contains('@')
        {
            if let Some((scheme_rest, host_part)) = arg.rsplit_once('@') {
                if let Some((scheme, _)) = scheme_rest.split_once("://") {
                    redacted.push(format!("{scheme}://[REDACTED]@{host_part}"));
                    continue;
                }
            }
        }

        // Flag followed by separate secret value (--token <value>)
        if arg.starts_with('-') && contains_sensitive_marker(&arg) {
            redacted.push(arg);
            redact_next = true;
            continue;
        }

        redacted.push(arg);
    }

    sanitize_os_string(&redacted.join(" "), max_chars)
}

/// Group helper/worker processes under their parent desktop application name.
pub fn derive_app_group(name: &str, exe_path: &str) -> String {
    let clean_name = sanitize_os_string(name, 80);
    let clean_path = sanitize_os_string(exe_path, 240);

    // macOS .app bundle resolution: /Applications/Visual Studio Code.app/Contents/...
    if let Some(app_idx) = clean_path.find(".app/") {
        let prefix = &clean_path[..app_idx];
        if let Some(bundle) = prefix.rsplit('/').next() {
            if !bundle.is_empty() {
                return sanitize_os_string(bundle, 64);
            }
        }
    }

    // Common multi-process browser & developer tool helper suffixes
    let lower = clean_name.to_ascii_lowercase();
    for (needle, canonical) in [
        ("google chrome", "Google Chrome"),
        ("chromium", "Chromium"),
        ("firefox", "Firefox"),
        ("safari", "Safari"),
        ("webkit", "Safari"),
        ("code helper", "Visual Studio Code"),
        ("electron", "Electron"),
        ("rust-analyzer", "Rust Toolchain"),
        ("rustc", "Rust Toolchain"),
        ("cargo", "Rust Toolchain"),
        ("node", "Node.js"),
        ("docker", "Docker"),
        ("postgres", "PostgreSQL"),
        ("spotlight", "Spotlight"),
        ("mds_stores", "Spotlight"),
        ("mdworker", "Spotlight"),
        ("windowserver", "WindowServer"),
    ] {
        if lower.contains(needle) {
            return canonical.to_string();
        }
    }

    // Strip common " Helper (...)" suffix
    if let Some(idx) = clean_name.find(" Helper") {
        let base = clean_name[..idx].trim();
        if !base.is_empty() {
            return base.to_string();
        }
    }

    if clean_name.is_empty() {
        "Unknown".to_string()
    } else {
        clean_name
    }
}

/// Guardrail check for system-critical processes that must never be terminated from UI.
pub fn is_protected_system_process(pid: u32, name: &str) -> bool {
    if pid <= 1 || pid == std::process::id() {
        return true;
    }

    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "kernel_task"
            | "launchd"
            | "windowserver"
            | "loginwindow"
            | "systemd"
            | "init"
            | "kthreadd"
            | "dbus-daemon"
            | "system"
            | "smss.exe"
            | "csrss.exe"
            | "wininit.exe"
            | "services.exe"
            | "lsass.exe"
            | "winlogon.exe"
            | "dwm.exe"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_control_chars_and_ansi() {
        let dirty = "\x1b[31mmalicious\x1b[0m\0\nname\twith\rcontrols";
        assert_eq!(sanitize_os_string(dirty, 64), "malicious name with controls");
    }

    #[test]
    fn redacts_secret_flags_and_urls() {
        let args = vec![
            "worker".to_string(),
            "--api-key=sk_live_12345".to_string(),
            "--password".to_string(),
            "hunter2".to_string(),
            "postgres://admin:supersecret@db.internal:5432/app".to_string(),
        ];
        let out = redact_cmdline(&args, 256);
        assert!(!out.contains("sk_live_12345"));
        assert!(!out.contains("hunter2"));
        assert!(!out.contains("supersecret"));
        assert!(out.contains("--api-key=[REDACTED]"));
        assert!(out.contains("--password [REDACTED]"));
        assert!(out.contains("postgres://[REDACTED]@db.internal:5432/app"));
    }

    #[test]
    fn resolves_macos_app_bundles() {
        let grp = derive_app_group(
            "Google Chrome Helper (Renderer)",
            "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper.app/Contents/MacOS/Helper",
        );
        assert_eq!(grp, "Google Chrome");
    }
}
