import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import {
  Boxes,
  CircleCheck,
  CircleX,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  MessageSquare,
  Plug,
  RefreshCw,
  Tablet,
  TriangleAlert,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { defaultMcpUrl, getMcpUrl, isHttps, mcpHealth, setMcpUrl } from '../api/mcpClient';
import AskClaude from './engineer/AskClaude';
import EngineerDashboard from './engineer/EngineerDashboard';
import ConnectClaude from './engineer/ConnectClaude';

/** Polls the MCP server's /health: is the server up, is Claude usable (key + model), is the backend reachable. */
function useMcpHealth() {
  const [health, setHealth] = useState({ state: 'checking' });

  const check = useCallback(async (recheck = false) => {
    setHealth((h) => ({ ...h, state: 'checking' }));
    try {
      const data = await mcpHealth({ recheck });
      setHealth({ state: 'ok', data });
    } catch (err) {
      setHealth({ state: 'error', error: err.message });
    }
  }, []);

  useEffect(() => {
    check();
    const id = setInterval(() => check(), 60000);
    return () => clearInterval(id);
  }, [check]);

  return { health, check };
}

function StatusPill({ health, check }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(getMcpUrl());
  const url = getMcpUrl();
  const data = health.data;
  const claudeOk = health.state === 'ok' && data?.claude?.ok;
  const serverDown = health.state === 'error';
  const tone = serverDown
    ? 'bg-red-50 text-red-700 ring-red-200'
    : health.state === 'checking' && !data
      ? 'bg-slate-100 text-slate-600 ring-slate-200'
      : claudeOk
        ? 'bg-emerald-50 text-emerald-800 ring-emerald-200'
        : 'bg-amber-50 text-amber-800 ring-amber-200';
  const label = serverDown ? 'MCP server offline' : !data ? 'Checking…' : claudeOk ? data.engineLabel : 'Basic mode';

  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 transition ${tone}`}>
        <span className="relative flex h-2.5 w-2.5">
          {claudeOk && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />}
          <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${serverDown ? 'bg-red-500' : claudeOk ? 'bg-emerald-500' : data ? 'bg-amber-500' : 'bg-slate-400'}`} />
        </span>
        <span className="max-w-[160px] truncate">{label}</span>
        <span className="hidden rounded-md bg-white/70 px-1.5 py-0.5 font-mono text-[10px] sm:inline">{isHttps(url) ? 'HTTPS' : 'HTTP'}</span>
      </button>

      {open && (
        <div className="absolute right-0 z-40 mt-2 w-[360px] animate-fade-in rounded-2xl border border-slate-200 bg-white p-4 text-sm shadow-xl">
          <p className="font-bold text-slate-900">Answer engine</p>
          <p className="mt-1 text-xs text-slate-500">Questions go from this browser to the MCP server, where Claude uses the read-only inventory tools.</p>
          <div className="mt-3 space-y-1.5 rounded-xl bg-slate-50 p-3 text-xs">
            <p className="flex items-center gap-1.5">
              {serverDown ? <CircleX className="h-4 w-4 text-red-600" /> : <CircleCheck className="h-4 w-4 text-emerald-600" />}
              MCP server: <strong>{serverDown ? 'unreachable' : health.state === 'checking' && !data ? 'checking…' : 'online'}</strong>
            </p>
            {data && (
              <>
                <p className="flex items-center gap-1.5">
                  {claudeOk ? <CircleCheck className="h-4 w-4 text-emerald-600" /> : <TriangleAlert className="h-4 w-4 text-amber-600" />}
                  Claude: <strong>{claudeOk ? `${data.engineLabel} · effort ${data.effort}` : 'not available - basic mode'}</strong>
                </p>
                {!claudeOk && data.claude?.error && <p className="pl-5 text-amber-800">{data.claude.error}</p>}
                <p className="flex items-center gap-1.5">
                  {data.backend === 'reachable' ? <CircleCheck className="h-4 w-4 text-emerald-600" /> : <CircleX className="h-4 w-4 text-red-600" />}
                  Inventory backend: <strong>{data.backend}</strong>
                </p>
                <p className="font-mono text-[10px] leading-relaxed text-slate-500">{(data.tools || []).join(' · ')}</p>
              </>
            )}
            {serverDown && <p className="text-red-600">{health.error}</p>}
            {!isHttps(url) && <p className="text-amber-700">Plain HTTP - use the HTTPS tunnel URL outside the office LAN.</p>}
          </div>
          <label className="mt-3 block text-xs font-semibold text-slate-600">
            MCP server URL
            <input value={draft} onChange={(e) => setDraft(e.target.value)} className="input mt-1 py-2 font-mono text-xs" placeholder="https://inventory-mcp.example.com" />
          </label>
          <div className="mt-2 flex items-center justify-between gap-2">
            <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => { setMcpUrl(''); setDraft(defaultMcpUrl()); check(true); }}>
              Reset
            </button>
            <div className="flex gap-2">
              <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => check(true)} disabled={health.state === 'checking'}>
                {health.state === 'checking' ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Re-check
              </button>
              <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={() => { setMcpUrl(draft); check(true); }}>
                Save & test
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const TABS = [
  { to: '/engineer', end: true, label: 'Ask Claude', icon: MessageSquare },
  { to: '/engineer/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/engineer/connect', label: 'Connect Claude', icon: Plug },
];

/** ENGINEER PORTAL (PCs / laptops): Ask Claude · read-only Dashboard · Connect Claude (connector set-up). */
export default function EngineerPortal() {
  const { user, logout, isAdmin } = useAuth();
  const { health, check } = useMcpHealth();

  return (
    <div className="flex h-full flex-col bg-slate-50">
      <header className="z-30 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="flex items-center gap-3 px-4 py-2.5 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white">
              <Boxes className="h-5 w-5" />
            </div>
            <div className="hidden leading-tight sm:block">
              <p className="text-sm font-extrabold text-slate-900">Smart Inventory</p>
              <p className="text-[11px] text-slate-500">Engineer portal</p>
            </div>
          </Link>

          <nav className="ml-2 flex items-center gap-1 sm:ml-6">
            {TABS.map(({ to, end, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-semibold transition ${
                    isActive ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-100'
                  }`
                }
              >
                <Icon className="h-4 w-4" />
                <span className="hidden md:inline">{label}</span>
              </NavLink>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            <StatusPill health={health} check={check} />
            {isAdmin && (
              <Link to="/kiosk" className="hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 lg:flex" title="Open the kiosk">
                <Tablet className="h-4 w-4" /> Kiosk
              </Link>
            )}
            <div className="hidden text-right leading-tight sm:block">
              <p className="text-xs font-bold text-slate-800">{user?.name}</p>
              <p className="text-[10px] uppercase tracking-wide text-slate-400">{user?.role === 'admin' ? 'Admin' : 'Engineer'}</p>
            </div>
            <button type="button" onClick={logout} className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 ring-1 ring-slate-200 hover:bg-slate-50" title="Sign out">
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <div className="min-h-0 flex-1">
        <Routes>
          <Route index element={<AskClaude health={health} />} />
          <Route path="dashboard" element={<EngineerDashboard />} />
          <Route path="connect" element={<ConnectClaude health={health} />} />
          <Route path="*" element={<Navigate to="/engineer" replace />} />
        </Routes>
      </div>
    </div>
  );
}
