import { getToken, storageGet, storageSet } from './axiosClient';

/**
 * Direct HTTPS client: Employee PC browser -> FastMCP Server.
 * The browser sends plain-English prompts straight to the MCP server (POST /api/mcp-query),
 * authenticated with the employee's JWT (the MCP server verifies it with the Inventory Backend).
 *
 * MCP server URL resolution (first match wins):
 *   1. URL saved from the connection pill in the Employee UI (localStorage)
 *   2. VITE_MCP_URL at build time, e.g. https://inventory-mcp.example.com
 *   3. Same host as this page on MCP_PORT from mcp-server/.env (default 8000)
 */
const MCP_URL_KEY = 'smart-inventory-mcp-url';

export function defaultMcpUrl() {
  if (import.meta.env.VITE_MCP_URL) return import.meta.env.VITE_MCP_URL.replace(/\/+$/, '');
  const { protocol, hostname } = window.location;
  // MCP_PORT from mcp-server/.env, injected by vite.config.js
  return `${protocol}//${hostname}:${import.meta.env.VITE_MCP_PORT || '8000'}`;
}

export function getMcpUrl() {
  return (storageGet(MCP_URL_KEY) || defaultMcpUrl()).replace(/\/+$/, '');
}

export function setMcpUrl(url) {
  const clean = String(url || '').trim().replace(/\/+$/, '');
  storageSet(MCP_URL_KEY, clean && clean !== defaultMcpUrl() ? clean : null);
}

export const isHttps = (url = getMcpUrl()) => url.startsWith('https://');

async function request(path, { method = 'GET', body, timeoutMs = 60000, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true });
  const base = getMcpUrl();

  try {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getToken() || ''}`,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.message || data.error || `MCP server error ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('The MCP server took too long to answer');
    if (error instanceof TypeError) throw new Error(`Cannot reach the FastMCP server at ${base}`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Plain-English question -> Claude (via the MCP server's read-only tools) ->
 * { answer, highlights (stat boxes), points, table, devices (item cards), focus, followUps, caveats, engine, engineLabel }
 */
export function askInventory(prompt, history = [], options = {}) {
  // Claude may chain several lookups for analysis questions - allow up to 2 minutes.
  return request('/api/mcp-query', { method: 'POST', body: { prompt, history }, timeoutMs: 120000, ...options });
}

/** { status, backend, engine: 'claude' | 'basic', engineLabel, model, claude: { ok, error } }. recheck=true re-tests Claude now. */
export function mcpHealth({ recheck = false } = {}) {
  return request(recheck ? '/health?recheck=1' : '/health', { timeoutMs: 15000 });
}

export function listMcpTools() {
  return request('/api/tools', { timeoutMs: 8000 });
}

export function callMcpTool(name, args = {}) {
  return request('/api/tools/call', { method: 'POST', body: { name, arguments: args } });
}
