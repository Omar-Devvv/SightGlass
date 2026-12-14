# Contributing to Sightglass

Thank you for contributing to Sightglass.

## Development setup

1. Install frontend dependencies: `npm install`
2. Verify TypeScript and production bundle: `npm run build`
3. Run Rust tests and benchmarks:
   ```bash
   cargo test --release --manifest-path src-tauri/Cargo.toml -- --nocapture
   ```
4. Launch the desktop app locally: `npm run tauri dev`

## Code & security standards

- Never introduce `dangerouslySetInnerHTML`, `innerHTML`, `eval`, inline `style={{ ... }}` attributes, or third-party CDN assets in the frontend.
- All new Tauri commands must validate inputs strictly in `src-tauri/src/commands.rs` and avoid widening `src-tauri/capabilities/default.json` without clear justification.
- All SQLite queries must use parameterized bindings (`params![...]`) and treat OS-sourced process strings as untrusted input via `sanitize::sanitize_os_string`.
- Keep hot-path Rust telemetry code allocation-lean and back performance changes with repeatable release benchmarks.
