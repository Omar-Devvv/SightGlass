# Security Best Practices Audit Report — Sightglass

## Executive Summary
Sightglass was designed and audited against React/TypeScript frontend security controls (`REACT-*`, `JS-*`, `FS-DOMC-001`), Tauri 2.0 capability isolation, and Rust OS/SQLite hardening standards. Zero Critical or High vulnerabilities remain in the codebase. All runtime checks passed with strict Content Security Policy enforcement (`script-src 'self'; style-src 'self'`), zero DOM XSS sinks, zero third-party network scripts/CDNs, parameterized SQLite queries, credential redaction on monitored process command lines, and OS-level process termination guardrails.

---

## Verified Controls & Compliance Matrix

| ID | Rule / Area | Status | Evidence (File & Line) |
|---|---|---|---|
| SEC-01 | `REACT-CSP-001` / `JS-CSP-001` Strict CSP | Pass | `src-tauri/tauri.conf.json:25-30` enforces `default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` and `freezePrototype: true`. `index.html:6-9` mirrors meta CSP (omitting unsupported meta-only `frame-ancestors`). Verified zero CSP console violations in Chromium. |
| SEC-02 | `REACT-XSS-001` / `REACT-DOM-001` Zero XSS Sinks | Pass | Full static scan across `src/` and `index.html` confirmed zero occurrences of `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, or inline `style={}` props. All OS process strings render via React JSX auto-escaping. |
| SEC-03 | `REACT-3P-001` / `REACT-SRI-001` Supply Chain & Zero CDNs | Pass | `IBM Plex Sans` and `IBM Plex Mono` are self-hosted via `@fontsource/*` (`src/main.tsx:3-7`). Zero external `<script>` or CDN `<link>` tags exist. `npm audit` reports `0 vulnerabilities`. |
| SEC-04 | `REACT-CONFIG-001` No Secrets / No Prod Source Maps | Pass | `vite.config.ts:18` sets `sourcemap: false` for production builds. No secrets, API keys, or `VITE_*` credentials exist in source or assets. |
| SEC-05 | `JS-STORAGE-001` / `REACT-POSTMSG-001` | Pass | Zero usage of `localStorage`, `sessionStorage`, or `window.postMessage`. State lives in React memory and local SQLite managed exclusively by Rust. |
| SEC-06 | Tauri 2.0 Least-Privilege Capabilities | Pass | `src-tauri/capabilities/default.json:1-9` grants only `core:default`. No shell, unrestricted filesystem, or HTTP plugins are loaded. |
| SEC-07 | Untrusted OS Telemetry Sanitization & Secret Redaction | Pass | `src-tauri/src/sanitize.rs:25-120` strips NUL bytes, ANSI escapes, and control characters from arbitrary process names/paths and redacts `--password`, `--token`, `--api-key`, and `user:pass@host` URLs before display or SQLite storage. Covered by unit tests (`sanitize.rs:216-237`). |
| SEC-08 | SQLite Injection Prevention & File Permissions | Pass | `src-tauri/src/storage.rs:26-44` restricts app data directory to `0700` and `sightglass.db` to `0600` on Unix. Every SQL query uses bound parameters (`params![...]`) with zero string interpolation. Public anomaly/incident IDs use random UUID v4 (`uuid::Uuid::new_v4()`), never incrementing integers. |
| SEC-09 | Safe OS Subprocess Invocation (macOS IPC) | Pass | `src-tauri/src/os_ipc.rs:88-140` invokes `/usr/sbin/lsof` by absolute path with static compile-time argument arrays (no shell, `Stdio::null()` stdin/stderr, bounded stdout caps). Linux (`os_ipc.rs:195-256`) parses `/proc` directly in pure Rust without subprocesses. |
| SEC-10 | Process Termination Guardrails & Command Bounds | Pass | `src-tauri/src/monitor.rs:334-377` and `src-tauri/src/sanitize.rs:186-211` block terminating PID ≤ 1, Sightglass's own PID, system-critical OS daemons, and processes owned by other Unix UIDs (`libc::geteuid()`). `src-tauri/src/commands.rs:24-86` allowlists timeline ranges, validates UUIDs before SQLite updates, and bounds sampling intervals to `500..=10000 ms`. |

---

## Low / Informational Observations

### Finding 01 — Dev-Mode `devCsp` Allows `'unsafe-inline'` for Vite CSS HMR (Informational)
- **Location:** `src-tauri/tauri.conf.json:27`
- **Evidence:** `"devCsp": "... style-src 'self' 'unsafe-inline' ..."`
- **Impact:** Applies exclusively during local `tauri dev` with Vite HMR on `127.0.0.1:1420`; production builds enforce strict `style-src 'self'` without `'unsafe-inline'`.
- **Recommendation:** Keep production `csp` strictly without `'unsafe-inline'` and avoid introducing runtime inline CSS styles in React components.

### Finding 02 — Windows IPC Discovery Scope (Informational)
- **Location:** `src-tauri/src/os_ipc.rs:259-268`
- **Evidence:** On Windows targets, `collect_windows_ipc_channels` currently defers to parent-child IPC broker lineage (`collect_parent_worker_channels`).
- **Recommendation:** When expanding native Windows loopback socket correlation, prefer direct Win32 `GetExtendedTcpTable` bindings over spawning `netstat.exe` so no shell or subprocess parsing is introduced.

### Finding 03 — Local Diagnostics JSON Export Handling (Informational)
- **Location:** `src/App.tsx:177-192` and `src-tauri/src/commands.rs:97-102`
- **Evidence:** `export_diagnostics_json` serializes the current `SystemSnapshot` (whose command lines are already redacted by `sanitize.rs`) into a client-side `Blob` download.
- **Recommendation:** Users sharing exported snapshots publicly should still review hostnames, local file paths, and local socket paths before uploading to public issue trackers.
