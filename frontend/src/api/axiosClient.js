import axios from 'axios';

/**
 * Axios instance for the Inventory Backend (REST over HTTPS/HTTP).
 * - Dev: leave VITE_BACKEND_URL empty -> Vite proxies /api and /ws to http://localhost:5000
 * - Prod: the backend serves the built UI itself (same origin), or set VITE_BACKEND_URL=https://inventory.example.com
 */
export const BACKEND_URL = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '');

export const TOKEN_KEY = 'smart-inventory-token';
export const USER_KEY = 'smart-inventory-user';
export const UI_PREF_KEY = 'smart-inventory-ui';

export function storageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function storageSet(key, value) {
  try {
    if (value === null || value === undefined) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable (private mode) - ignore */
  }
}

export const getToken = () => storageGet(TOKEN_KEY);

const api = axios.create({
  baseURL: `${BACKEND_URL}/api`,
  timeout: 20000,
});

api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const url = error.config?.url || '';
    if (error.response?.status === 401 && !url.includes('/auth/login')) {
      window.dispatchEvent(new CustomEvent('auth:expired'));
    }
    return Promise.reject(error);
  }
);

/** Human readable message from an axios error. */
export function apiError(error, fallback = 'Something went wrong') {
  if (error?.response?.data?.message) return error.response.data.message;
  if (error?.response?.data?.error) return error.response.data.error;
  if (error?.code === 'ECONNABORTED') return 'The Inventory Backend took too long to respond';
  if (error?.message === 'Network Error') return 'Cannot reach the Inventory Backend';
  return error?.message || fallback;
}

/** ws(s)://<backend>/ws?token=<jwt> for live kiosk updates. */
export function wsUrl() {
  const base = BACKEND_URL || window.location.origin;
  const url = new URL('/ws', base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('token', getToken() || '');
  return url.toString();
}

export default api;
