# Security Policy

## Local-first threat model
Sightglass is a local desktop instrument that inspects running processes, resource usage, and local IPC endpoints on the host machine. It makes zero outbound network calls and embeds no analytics, telemetry uploaders, or third-party scripts.

## Implemented controls
- **Least-privilege Tauri 2.0 capability (`src-tauri/capabilities/default.json`):** Grants only `core:default`. Shell execution, unrestricted filesystem access, and remote HTTP plugins are not enabled.
- **Strict Content Security Policy & Prototype Freezing (`src-tauri/tauri.conf.json`):** Enforces `script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'none'`, `freezePrototype: true`, and self-hosted IBM Plex font assets with zero CDN dependencies.
- **Untrusted OS metadata sanitization (`src-tauri/src/sanitize.rs`):** Strips NUL bytes, ANSI escape sequences, and control characters from process names and executable paths, and redacts credentials from CLI arguments (`--password`, `--token`, `--api-key`, `user:pass@host`) before UI rendering or SQLite persistence.
- **Database privacy (`src-tauri/src/storage.rs`):** Creates the local SQLite database inside the user's application data directory with `0700` directory and `0600` file permissions on Unix systems, using parameterized queries exclusively.
- **Process termination guardrails (`src-tauri/src/monitor.rs`):** Blocks terminating PID ≤ 1, Sightglass itself, system-critical OS daemons, and processes owned by other UIDs on Unix, backed by a two-step UI confirmation.

## Reporting a vulnerability
Please report security issues privately by opening a GitHub Security Advisory on the repository rather than filing a public issue with exploit details. Include reproduction steps, OS version, and affected component.
