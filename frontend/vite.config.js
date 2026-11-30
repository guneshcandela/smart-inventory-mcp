import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/** Reads KEY from another service's .env (single source of truth for ports). */
function readEnvValue(file, key) {
  try {
    const match = fs.readFileSync(file, 'utf8').match(new RegExp(`^\\s*${key}\\s*=\\s*"?([^"\\r\\n#]*)"?`, 'm'));
    return match ? match[1].trim() : '';
  } catch {
    return '';
  }
}

// Dev server proxies /api and /ws to the Inventory Backend, so the browser can use relative URLs.
// The FastMCP server is called DIRECTLY by the browser (VITE_MCP_URL, else same host on MCP_PORT).
// Ports come from the services' own .env files, so a port is changed in ONE place:
//   backend port -> backend/.env PORT          MCP port -> mcp-server/.env MCP_PORT
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const root = path.resolve(process.cwd(), '..');
  const backendPort = readEnvValue(path.join(root, 'backend', '.env'), 'PORT') || '5000';
  const mcpPort = env.VITE_MCP_PORT || readEnvValue(path.join(root, 'mcp-server', '.env'), 'MCP_PORT') || '8000';
  const backend = env.VITE_DEV_BACKEND_PROXY || `http://localhost:${backendPort}`;

  return {
    plugins: [react()],
    define: {
      'import.meta.env.VITE_MCP_PORT': JSON.stringify(mcpPort),
    },
    server: {
      host: true,
      port: 5173,
      proxy: {
        '/api': { target: backend, changeOrigin: true },
        '/ws': { target: backend.replace(/^http/, 'ws'), ws: true, changeOrigin: true },
      },
    },
    preview: {
      host: true,
      port: 4173,
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
      chunkSizeWarningLimit: 900,
    },
  };
});
