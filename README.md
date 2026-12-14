<p align="center">
  <img src="brand/sightglass-app-icon.svg" width="84" height="84" alt="Sightglass app icon" />
</p>

<h1 align="center">Sightglass</h1>

<p align="center">
  A local desktop instrument for inspecting live processes, inter-process communication, resource anomalies, and system slowdowns.
</p>

---

## What Sightglass shows you

- **Live process topology:** Inspect parent-child lineages in a flat table, indented hierarchy tree, or interactive multi-tier graph overlaid with active IPC channels.
- **Per-application resource accounting:** Roll up multi-process apps (browsers, Electron apps, compiler toolchains, databases) alongside individual PIDs across CPU, resident memory, disk throughput, and network traffic.
- **Unusual consumption detection:** Zero-allocation O(1) rolling `RingStats` baselines in Rust flag statistical z-score CPU spikes, sustained memory growth, disk I/O thrash, child-process spawn bursts, and global contention.
- **Background IPC visibility:** Correlates live Unix domain sockets, loopback TCP pairs, POSIX pipes, and worker channels across macOS, Linux, and Windows so you can see which background services talk to each other.
- **SQLite performance timeline:** Persists sampled metrics, top process snapshots, anomalies, and slowdown episodes to a local WAL-mode SQLite database for historical scrubbing from 5 minutes to 24 hours.
- **Slowdown attribution:** Scores real-time CPU, memory, and I/O contention and ranks the exact applications responsible with plain-language explanations.

## Architecture

```
React 19 + TypeScript (Vite)        Overview · Process Explorer · Topology · IPC · Timeline · Anomalies
        │  Tauri 2.0 Commands & Events (strict CSP, zero inline styles, least-privilege capabilities)
Rust Monitoring Engine (src-tauri)  sysinfo telemetry · O(1) RingStats analyzer · slowdown attribution
        ├── OS APIs                 macOS lsof socket/TCP · Linux /proc/fd & /proc/net · Windows IPC
        └── Embedded SQLite         rusqlite (bundled) · WAL mode · parameterized queries · 0600 perms
```

## Rust performance engineering

Heavy telemetry work runs natively in Rust off the UI thread so the frontend stays light and responsive:

- **O(1) zero-allocation rolling statistics (`src-tauri/src/analyzer.rs`):** `RingStats<60>` replaces per-tick heap allocations and linear window scans with an inline fixed ring buffer plus running sum and sum-of-squares (with periodic drift resynchronization). Measured in `--release` mode across 500 processes × 120 ticks: **10.99 ms → 0.26 ms (42.2× speedup)** with mathematically identical mean and standard deviation.
- **Immutable process metadata caching (`src-tauri/src/monitor.rs`):** Caches sanitized executable paths, redacted command lines, and `.app` bundle groupings per `(pid, start_time)` so each 1s tick refreshes only dynamic CPU, memory, and disk counters.
- **Throttled IPC correlation & batched SQLite transactions (`src-tauri/src/os_ipc.rs`, `src-tauri/src/storage.rs`):** Socket discovery runs on a 4-second cadence and historical ticks commit in single prepared WAL transactions with automatic retention pruning.

## Security posture

Sightglass runs 100% locally with zero outbound network telemetry and self-hosted IBM Plex fonts:

- Least-privilege Tauri 2.0 capabilities (`core:default` only) and `freezePrototype: true`
- Strict production CSP (`default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'`)
- Automatic redaction of secret flags (`--password`, `--token`, `--api-key`, `user:pass@host`) and ANSI/control stripping on OS metadata
- Restricted `0600` POSIX permissions on the local SQLite database and OS-enforced guardrails blocking termination of kernel/system/foreign-UID processes

See [SECURITY.md](SECURITY.md) and [security_best_practices_report.md](security_best_practices_report.md) for the full audit.

## Download & Releases

Prebuilt desktop installers are built automatically via [`.github/workflows/release.yml`](.github/workflows/release.yml):

- **macOS (Apple Silicon & Intel):** `Sightglass_*_aarch64.dmg` / `Sightglass_*_x64.dmg`
- **Windows (x64):** `Sightglass_*_x64-setup.exe` (NSIS installer) and `.msi`
- **Linux (x64):** `.AppImage` and `.deb`

To publish a new GitHub Release with `.dmg` and `.exe` downloads:

```bash
git tag v0.1.0
git push origin v0.1.0
```

## Getting started

### Prerequisites

- **Node.js** 20+ and **npm**
- **Rust** 1.78+ (`cargo`, `rustc`)
- **Platform Tauri 2.0 prerequisites:** Xcode Command Line Tools (macOS), WebView2 + MSVC Build Tools (Windows), or `libwebkit2gtk-4.1-dev` / `libayatana-appindicator3-dev` (Linux)

### Install & run

```bash
npm install

# Run the full desktop application (Tauri 2.0 + Rust engine + SQLite)
npm run tauri dev

# Build a release desktop bundle
npm run tauri build
```

### Frontend preview & verification

```bash
# Typecheck and build the React production bundle
npm run build

# Run Rust unit tests and the RingStats release benchmark
cargo test --release --manifest-path src-tauri/Cargo.toml -- --nocapture
```

## Project structure

```
brand/                         Master vector logos (100/100 audited SVGs)
docs/BRAND.md                  Compact brand & logo usage guidelines
src/
  components/                  Overview, Processes, Topology, Channels, Timeline, Anomalies
  lib/                         Tauri IPC bridge + formatting helpers
  styles/                      Design tokens & zero-inline-style CSS
src-tauri/
  capabilities/                Least-privilege Tauri 2.0 permissions
  icons/                       Multi-platform PNG, ICNS, and ICO app icons
  src/
    analyzer.rs                O(1) RingStats anomaly detector & slowdown attribution
    commands.rs                Validated Tauri 2.0 IPC command handlers
    monitor.rs                 Cross-platform sysinfo monitoring engine + metadata cache
    os_ipc.rs                  OS-specific Unix socket, pipe, and loopback TCP discovery
    sanitize.rs                OS string sanitization, secret redaction & process guards
    storage.rs                 Embedded WAL-mode SQLite historical metrics store
```

## License

MIT — see [LICENSE](LICENSE).
