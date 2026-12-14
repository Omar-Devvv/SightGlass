<p align="center">
  <img src="brand/sightglass-app-icon.svg" width="76" height="76" alt="Sightglass icon" />
</p>

<h1 align="center">Sightglass</h1>

<p align="center">
  A local desktop system telemetry instrument built with Tauri 2.0, Rust, SQLite, and React.<br />
  See every running process, how background services talk to each other, what spiked unexpectedly, and which applications are slowing your machine down.
</p>

<p align="center">
  <a href="#download">Download (.dmg / .exe)</a> &middot;
  <a href="#screenshots">Screenshots</a> &middot;
  <a href="#architecture">Architecture</a> &middot;
  <a href="#rust-performance">Performance</a> &middot;
  <a href="#security">Security</a>
</p>

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/overview-light.png" />
    <img src="docs/screenshots/overview-light.png" alt="Sightglass live telemetry workbench" width="100%" />
  </picture>
</p>

---

## Why Sightglass

Standard task managers show a flat list of numbers in the current second. When your fans spin up or your machine stutters ten minutes ago, they rarely tell you *which parent spawned the runaway worker*, *which background daemons are talking over a local socket*, or *which application bundle caused the slowdown*.

Sightglass runs a native Rust monitoring engine locally on macOS, Windows, and Linux and streams structured telemetry into a lightweight desktop workbench (~5 MB app bundle, zero cloud backend, zero outbound network calls).

### Core capabilities

- **Live hardware & per-core telemetry:** Real-time CPU utilization with a per-core vertical micro-meter, physical + swap memory pressure, aggregate and per-process disk read/write throughput, and per-interface network rates.
- **Process explorer & parent-child tree:** Inspect processes in flat or indented hierarchy tree modes, filter by application/background/anomalous drift, inspect per-process historical CPU trajectories, and safely terminate user-owned processes with OS guardrails.
- **Process & IPC topology graph:** Interactive multi-tier schematic separating root daemons, services, helpers, and sub-processes — overlaid with live Unix domain sockets, loopback TCP sessions, and pipes.
- **Statistical anomaly detection:** Zero-allocation O(1) rolling baselines in Rust detect CPU spikes, sustained memory growth, disk I/O thrash, child-process spawn bursts, and system contention automatically.
- **Slowdown attribution:** Computes a composite CPU/memory/I/O contention score (0–100) and ranks the exact applications responsible with concrete root-cause explanations.
- **SQLite performance timeline:** Persists sampled metrics, top process snapshots, anomalies, and slowdown episodes into a local WAL-mode SQLite database so you can scrub history across 5m, 15m, 30m, 1h, 2h, and 24h windows.

---

## Screenshots

### Overview — Studio Paper Light & Carbon Bench Dark

| Studio Paper Light | Carbon Bench Dark |
| :---: | :---: |
| ![Sightglass overview in light mode](docs/screenshots/overview-light.png) | ![Sightglass overview in dark mode](docs/screenshots/overview-dark.png) |

### Process Explorer — Parent Tree & Process Inspector

Click any process to open the sticky inspector showing its live SQLite CPU trajectory, credential-redacted command line, clickable parent/child lineage, active IPC channels, and protected termination controls.

![Sightglass Process Explorer with Tree view and rustc Inspector](docs/screenshots/processes-tree.png)

### Process & IPC Schematic Graph

Hover or select any node to trace its parent-child spawn lineage (solid curves) alongside live inter-process communication over Unix sockets, pipes, and loopback TCP (dashed teal arcs).

![Sightglass Process Relationships and IPC Schematic Graph](docs/screenshots/process-graph.png)

---

## Download

### Prebuilt installers (`.dmg`, `.exe`, `.AppImage`)

Download the latest release from the repository's **Releases** page once published:

| Platform | Installer |
|---|---|
| macOS (Apple Silicon) | `Sightglass_*_aarch64.dmg` |
| macOS (Intel) | `Sightglass_*_x64.dmg` |
| Windows (x64) | `Sightglass_*_x64-setup.exe` (NSIS) / `.msi` |
| Linux (x64) | `.AppImage` / `.deb` |

Releases are built automatically across macOS, Windows, and Linux via [`.github/workflows/release.yml`](.github/workflows/release.yml) whenever a version tag (`v*`) is pushed:

```bash
git tag v0.1.0
git push origin v0.1.0
```

### Build from source

**Prerequisites:** Node.js 20+, Rust 1.78+, and [Tauri 2.0 platform prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
git clone https://github.com/<your-username>/sightglass.git
cd sightglass
npm install

# Run the live desktop application in development mode
npm run tauri dev

# Build a release desktop installer (.dmg on macOS, .exe/.msi on Windows, .AppImage/.deb on Linux)
npm run tauri build
```

---

## Architecture

```
React 19 + TypeScript (Vite)        Top toolbar · Hardware strip · Split-pane workbench · Status bar
        │  Tauri 2.0 Commands & Events (strict CSP, zero inline styles, least-privilege capabilities)
Rust Monitoring Engine (src-tauri)  sysinfo telemetry · O(1) RingStats analyzer · slowdown attribution
        ├── Operating System APIs   macOS /usr/sbin/lsof · Linux /proc/fd & /proc/net · Windows IPC
        └── Embedded SQLite         rusqlite (bundled) · WAL mode · parameterized queries · 0600 perms
```

### Cross-platform OS IPC discovery

| Operating System | IPC Discovery Strategy |
|---|---|
| **macOS** | Invokes `/usr/sbin/lsof` by absolute path with static compile-time flags (no shell, bounded buffers) to correlate shared Unix domain socket paths and bidirectional loopback TCP endpoints across PIDs. |
| **Linux** | Reads `/proc/<pid>/fd`, `/proc/net/unix`, and `/proc/net/tcp` directly in pure Rust with zero external subprocesses to map shared POSIX pipe inodes and Unix sockets. |
| **Windows** | Tracks parent-child worker IPC lineages cleanly under Windows targets (structured for native Win32 IP Helper expansion). |

---

## Rust performance

All heavy telemetry processing runs in Rust on background threads so the React webview only renders compact, pre-aggregated snapshots:

- **O(1) zero-allocation rolling statistics (`src-tauri/src/analyzer.rs`):** `RingStats<60>` uses a stack-allocated fixed ring buffer with running sum and sum-of-squares (resynchronized every 256 writes to prevent IEEE-754 drift), eliminating per-tick heap allocations and O(W) scans.
- **Immutable process metadata cache (`src-tauri/src/monitor.rs`):** Resolves executable paths, `.app` bundle groupings, and redacted command lines once per `(pid, start_time)` instead of re-reading OS process paths every second.
- **Throttled IPC correlation & batched SQLite WAL writes (`src-tauri/src/os_ipc.rs`, `src-tauri/src/storage.rs`):** IPC discovery runs every 4 seconds and SQLite persists snapshots inside single prepared WAL transactions with automatic retention pruning (24 h metrics, 2 h per-PID snapshots, 7 d anomalies).

### Measured release benchmark (`500 processes × 120 ticks`)

| Implementation | Elapsed (`--release`) | Relative Speed |
|---|---:|---:|
| Naive `VecDeque` copy + linear scan | `10.81 ms` | `1.0×` |
| Zero-allocation O(1) `RingStats<60>` | `0.26 ms` | **`42.1× faster`** |

Reproduce locally:

```bash
cargo test --release --manifest-path src-tauri/Cargo.toml -- --nocapture
```

---

## Security

Sightglass operates strictly locally with zero analytics, zero telemetry upload, and zero third-party CDNs:

- **Least-privilege Tauri 2.0 capability (`src-tauri/capabilities/default.json`):** Grants only `core:default`. Shell, unrestricted filesystem, and remote HTTP plugins are disabled.
- **Strict Content Security Policy (`src-tauri/tauri.conf.json`):** Production builds enforce `default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'none'` with `freezePrototype: true` and self-hosted `IBM Plex Sans` / `IBM Plex Mono` fonts.
- **Zero DOM XSS sinks:** No `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `localStorage`, or inline `style={}` attributes anywhere in `src/`.
- **Untrusted OS string sanitization & secret redaction (`src-tauri/src/sanitize.rs`):** Strips NUL bytes, control characters, and ANSI escapes from arbitrary process metadata and redacts `--password`, `--token`, `--api-key`, and `user:pass@host` URLs before display or SQLite storage.
- **Local database privacy & process guardrails:** SQLite files are created with `0600` permissions (`0700` parent directory) on Unix using bound SQL parameters exclusively. Process termination blocks PID ≤ 1, Sightglass itself, protected OS daemons, and foreign-UID processes.

See [SECURITY.md](SECURITY.md) and [security_best_practices_report.md](security_best_practices_report.md) for the complete audit report.

---

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `1` – `6` | Switch between Overview, Processes, Graph, IPC, Timeline, and Anomalies |
| `/` | Focus process search filter |
| `Esc` | Close the Process Inspector pane |

---

## Project structure

```
brand/                         Audited 100/100 vector logo masters (color, dark, black, white, app icon)
docs/
  BRAND.md                     Compact brand and logo usage guidelines
  screenshots/                 Rendered desktop screenshots
src/
  components/                  TopBar, HardwareStrip, StatusBar, Overview, Processes, Topology, Channels, Timeline, Anomalies
  lib/                         Tauri IPC bridge and deterministic number/time formatters
  styles/                      Design tokens and zero-inline-style workbench stylesheet
src-tauri/
  capabilities/                Least-privilege Tauri 2.0 permissions
  icons/                       Multi-platform PNG, ICNS, and ICO app icons
  src/
    analyzer.rs                O(1) RingStats anomaly detection & slowdown attribution engine
    commands.rs                Input-validated Tauri 2.0 IPC command handlers
    monitor.rs                 Cross-platform sysinfo monitoring engine + process metadata cache
    os_ipc.rs                  macOS, Linux, and Windows inter-process communication discovery
    sanitize.rs                OS string sanitization, secret redaction & termination guardrails
    storage.rs                 Embedded WAL-mode SQLite historical metrics & event store
```

## License

MIT — see [LICENSE](LICENSE).
