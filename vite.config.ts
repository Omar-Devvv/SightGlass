import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Security: keep source maps disabled in production bundles (REACT-CONFIG-001 / §3.1)
// and bind dev server strictly to localhost for Tauri webview IPC.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    minify: 'esbuild',
  },
});
