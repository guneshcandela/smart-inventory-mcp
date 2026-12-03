import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import api, { TOKEN_KEY, USER_KEY, UI_PREF_KEY, getToken, storageGet, storageSet } from '../api/axiosClient';

const AuthContext = createContext(null);

function readStoredUser() {
  try {
    const raw = storageGet(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => getToken());
  const [user, setUser] = useState(() => (getToken() ? readStoredUser() : null));
  const [checking, setChecking] = useState(() => Boolean(getToken()));

  const logout = useCallback(() => {
    storageSet(TOKEN_KEY, null);
    storageSet(USER_KEY, null);
    setToken(null);
    setUser(null);
  }, []);

  // Verify a stored session with the backend on first load.
  useEffect(() => {
    if (!token) {
      setChecking(false);
      return;
    }
    let cancelled = false;
    api
      .get('/auth/me')
      .then(({ data }) => {
        if (cancelled) return;
        setUser(data.user);
        storageSet(USER_KEY, JSON.stringify(data.user));
      })
      .catch((error) => {
        // Only a 401 ends the session - a network blip keeps the cached user.
        if (!cancelled && error.response?.status === 401) logout();
      })
      .finally(() => !cancelled && setChecking(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onExpired = () => logout();
    window.addEventListener('auth:expired', onExpired);
    return () => window.removeEventListener('auth:expired', onExpired);
  }, [logout]);

  const login = useCallback(async (email, password) => {
    const { data } = await api.post('/auth/login', { email, password });
    storageSet(TOKEN_KEY, data.token);
    storageSet(USER_KEY, JSON.stringify(data.user));
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, []);

  const value = useMemo(
    () => ({
      token,
      user,
      checking,
      isAuthenticated: Boolean(token && user),
      isAdmin: user?.role === 'admin',
      login,
      logout,
      preferredUi: storageGet(UI_PREF_KEY) === 'kiosk' ? 'kiosk' : 'engineer',
      setPreferredUi: (ui) => storageSet(UI_PREF_KEY, ui),
    }),
    [token, user, checking, login, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
