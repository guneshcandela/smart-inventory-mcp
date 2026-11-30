import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  Bot,
  Boxes,
  CircleCheck,
  CircleX,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  MapPin,
  Package,
  PackageOpen,
  RefreshCw,
  Send,
  Server,
  Sparkles,
  Tablet,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import api, { apiError } from '../api/axiosClient';
import { askInventory, getMcpUrl, isHttps, mcpHealth, setMcpUrl, defaultMcpUrl } from '../api/mcpClient';

const EXAMPLES = [
  'How many ESP32 boards are in stock?',
  'Show low stock items',
  'List deployed routers',
  'Where is sw-lab-01?',
  'Give me an inventory summary',
];

const STATUS_STYLES = {
  available: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  in_use: 'bg-sky-50 text-sky-700 ring-sky-200',
  deployed: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  reserved: 'bg-violet-50 text-violet-700 ring-violet-200',
  maintenance: 'bg-amber-50 text-amber-800 ring-amber-200',
  faulty: 'bg-red-50 text-red-700 ring-red-200',
  retired: 'bg-slate-100 text-slate-600 ring-slate-200',
};

const STATUS_LABEL = {
  available: 'Available',
  in_use: 'In use',
  deployed: 'Deployed',
  reserved: 'Reserved',
  maintenance: 'Maintenance',
  faulty: 'Faulty',
  retired: 'Retired',
};

function StatusPill({ status }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${STATUS_STYLES[status] || STATUS_STYLES.retired}`}>
      {STATUS_LABEL[status] || status}
    </span>
  );
}

/** Renders **bold** segments and keeps line breaks from the MCP answer. */
function RichText({ text }) {
  return (
    <div className="whitespace-pre-line text-[15px] leading-relaxed text-slate-800">
      {String(text || '')
        .split(/(\*\*[^*]+\*\*)/g)
        .map((part, i) =>
          part.startsWith('**') && part.endsWith('**') ? (
            <strong key={i} className="font-bold text-slate-900">
              {part.slice(2, -2)}
            </strong>
          ) : (
            <Fragment key={i}>{part}</Fragment>
          )
        )}
    </div>
  );
}

function DeviceCard({ device }) {
  const out = device.quantity <= 0 && ['available', 'reserved'].includes(device.status);
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-bold text-slate-900" title={device.deviceName}>
            {device.deviceName}
          </p>
          <p className="truncate font-mono text-[11px] text-slate-500">
            {device.deviceKey} · {device.unitId}
            {device.hostname ? ` · ${device.hostname}` : ''}
          </p>
        </div>
        <div className="text-right">
          <p className={`text-2xl font-extrabold leading-none ${out ? 'text-red-600' : device.isLowStock ? 'text-amber-600' : 'text-slate-900'}`}>
            {device.quantity}
          </p>
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">qty</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusPill status={device.status} />
        {device.category && (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">{device.category}</span>
        )}
        {out ? (
          <span className="rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">Out of stock</span>
        ) : device.isLowStock ? (
          <span className="rounded-full bg-amber-400 px-2 py-0.5 text-[11px] font-bold text-amber-950">Reorder</span>
        ) : null}
      </div>
      {device.location && (
        <p className="flex items-center gap-1 truncate text-xs text-slate-500">
          <MapPin className="h-3.5 w-3.5 shrink-0" />
          {device.location}
        </p>
      )}
    </div>
  );
}

function Kpi({ label, value, tone = 'slate', icon: Icon }) {
  const tones = {
    slate: 'text-slate-900',
    green: 'text-emerald-600',
    amber: 'text-amber-600',
    red: 'text-red-600',
    brand: 'text-brand-600',
  };
  return (
    <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {Icon && <Icon className="h-3.5 w-3.5" />}
        {label}
      </p>
      <p className={`mt-1 text-2xl font-extrabold ${tones[tone]}`}>{value ?? '–'}</p>
    </div>
  );
}

function OptionalDashboard() {
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await api.get('/kiosk/summary');
      setSummary(data);
    } catch (err) {
      setError(apiError(err, 'Could not load the dashboard'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const t = summary?.totals;
  const maxUnits = Math.max(1, ...(summary?.byCategory || []).map((c) => c.units));

  return (
    <section className="animate-fade-in border-b border-slate-200 bg-slate-50/80 px-4 py-4 sm:px-6">
      <div className="mx-auto max-w-5xl">
        <div className="mb-3 flex items-center justify-between">
          <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500">
            <LayoutDashboard className="h-4 w-4" /> Optional dashboard · read-only · Inventory Backend
          </p>
          <button type="button" onClick={load} className="btn-ghost px-3 py-1.5 text-xs" disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
        {error ? (
          <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700 ring-1 ring-red-200">{error}</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Kpi label="Total units" value={t?.totalUnits} icon={Package} />
              <Kpi label="In stock" value={t?.availableUnits} tone="green" icon={PackageOpen} />
              <Kpi label="Deployed" value={t?.deployedUnits} tone="brand" icon={Server} />
              <Kpi label="Need to order" value={t?.lowStockCount} tone="amber" icon={TriangleAlert} />
              <Kpi label="Out of stock" value={t?.outOfStockCount} tone="red" icon={CircleX} />
              <Kpi label="Moves (24h)" value={t?.movementsLast24h} icon={Activity} />
            </div>
            {summary?.byCategory?.length > 0 && (
              <div className="mt-3 grid gap-x-6 gap-y-1.5 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-2">
                {summary.byCategory.map((c) => (
                  <div key={c.category} className="flex items-center gap-3 text-xs">
                    <span className="w-36 truncate font-medium text-slate-600">{c.category}</span>
                    <span className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                      <span className="block h-full rounded-full bg-brand-500" style={{ width: `${(c.units / maxUnits) * 100}%` }} />
                    </span>
                    <span className="w-10 text-right font-bold tabular-nums text-slate-800">{c.units}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function ConnectionPill() {
  const [health, setHealth] = useState({ state: 'checking' });
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(getMcpUrl());
  const url = getMcpUrl();

  const check = useCallback(async () => {
    setHealth({ state: 'checking' });
    try {
      const data = await mcpHealth();
      setHealth({ state: 'ok', data });
    } catch (err) {
      setHealth({ state: 'error', error: err.message });
    }
  }, []);

  useEffect(() => {
    check();
    const id = setInterval(check, 60000);
    return () => clearInterval(id);
  }, [check]);

  const ok = health.state === 'ok';
  const host = url.replace(/^https?:\/\//, '');

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 transition ${
          ok ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : health.state === 'checking' ? 'bg-slate-100 text-slate-600 ring-slate-200' : 'bg-red-50 text-red-700 ring-red-200'
        }`}
        title={`Queries go directly to the FastMCP server at ${url}`}
      >
        <span className="relative flex h-2.5 w-2.5">
          {ok && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />}
          <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${ok ? 'bg-emerald-500' : health.state === 'checking' ? 'bg-slate-400' : 'bg-red-500'}`} />
        </span>
        <span className="hidden sm:inline">FastMCP Server</span>
        <span className="rounded-md bg-white/70 px-1.5 py-0.5 font-mono text-[10px]">{isHttps(url) ? 'HTTPS' : 'HTTP'}</span>
        <span className="hidden max-w-[180px] truncate font-normal md:inline">{host}</span>
      </button>

      {open && (
        <div className="absolute right-0 z-30 mt-2 w-[340px] animate-fade-in rounded-2xl border border-slate-200 bg-white p-4 text-sm shadow-xl">
          <p className="font-bold text-slate-900">Query path: this PC → FastMCP server</p>
          <p className="mt-1 text-xs text-slate-500">
            Prompts are sent directly to the MCP server, which runs read-only tools against the Inventory Backend.
          </p>
          <div className="mt-3 space-y-1.5 rounded-xl bg-slate-50 p-3 text-xs">
            <p className="flex items-center gap-1.5">
              {ok ? <CircleCheck className="h-4 w-4 text-emerald-600" /> : <CircleX className="h-4 w-4 text-red-600" />}
              MCP server: <strong>{ok ? 'online' : health.state === 'checking' ? 'checking…' : 'unreachable'}</strong>
            </p>
            {ok && (
              <>
                <p>Backend: <strong>{health.data.backend}</strong></p>
                <p>Answer engine: <strong>{health.data.engine === 'claude' ? `Claude (${health.data.model})` : 'Built-in tool router'}</strong></p>
                <p className="font-mono text-[10px] text-slate-500">{(health.data.tools || []).join(' · ')}</p>
              </>
            )}
            {!ok && health.error && <p className="text-red-600">{health.error}</p>}
            {!isHttps(url) && <p className="text-amber-700">Using plain HTTP — expose the MCP server over HTTPS (cloudflared / Tailscale) for production.</p>}
          </div>
          <label className="mt-3 block text-xs font-semibold text-slate-600">
            MCP server URL
            <input value={draft} onChange={(e) => setDraft(e.target.value)} className="input mt-1 py-2 font-mono text-xs" placeholder="https://inventory-mcp.example.com" />
          </label>
          <div className="mt-2 flex justify-between gap-2">
            <button
              type="button"
              className="btn-ghost px-3 py-1.5 text-xs"
              onClick={() => {
                setMcpUrl('');
                setDraft(defaultMcpUrl());
                check();
              }}
            >
              Reset
            </button>
            <div className="flex gap-2">
              <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setOpen(false)}>
                Close
              </button>
              <button
                type="button"
                className="btn-primary px-3 py-1.5 text-xs"
                onClick={() => {
                  setMcpUrl(draft);
                  check();
                }}
              >
                Save & test
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function AssistantMessage({ message, onRetry }) {
  if (message.error) {
    return (
      <div className="flex gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-100 text-red-600">
          <TriangleAlert className="h-5 w-5" />
        </div>
        <div className="rounded-2xl rounded-tl-md bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">
          <p className="font-semibold">Couldn’t get an answer</p>
          <p>{message.error}</p>
          <button type="button" onClick={onRetry} className="mt-2 text-xs font-bold underline">
            Try again
          </button>
        </div>
      </div>
    );
  }

  const r = message.result;
  return (
    <div className="flex gap-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-white shadow-sm">
        <Bot className="h-5 w-5" />
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        <div className="rounded-2xl rounded-tl-md bg-white px-4 py-3 shadow-sm ring-1 ring-slate-200">
          <RichText text={r.answer} />
          <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 font-semibold text-brand-700">
              <Server className="h-3 w-3" /> via FastMCP
            </span>
            {(r.toolCalls || []).map((c, i) => (
              <span key={`${c.tool}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-mono text-slate-700">
                <Wrench className="h-3 w-3" /> {c.tool}
              </span>
            ))}
            <span className="rounded-full bg-slate-100 px-2 py-0.5">
              {r.engine === 'claude' ? `Claude · ${r.model}` : 'Built-in tool router'}
            </span>
            {r.fallbackReason && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">{r.fallbackReason}</span>}
            {typeof r.elapsedMs === 'number' && <span>{r.elapsedMs} ms</span>}
            <span className="ml-auto text-slate-400">read-only</span>
          </div>
        </div>
        {r.devices?.length > 0 && (
          <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
            {r.devices.slice(0, 12).map((d) => (
              <DeviceCard key={d.id || d.unitId} device={d} />
            ))}
          </div>
        )}
        {r.devices?.length > 12 && <p className="text-xs text-slate-500">+ {r.devices.length - 12} more results</p>}
      </div>
    </div>
  );
}

export default function EmployeeQueryUI() {
  const { user, logout, isAdmin } = useAuth();
  const [messages, setMessages] = useState([]);
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [showDashboard, setShowDashboard] = useState(false);
  const scrollRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, loading]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [prompt]);

  const ask = useCallback(
    async (text) => {
      const question = String(text || '').trim();
      if (!question || loading) return;
      const history = messages
        .filter((m) => !m.error)
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.role === 'user' ? m.text : m.result?.answer || '' }));

      setMessages((prev) => [...prev, { id: crypto.randomUUID?.() || String(Date.now()), role: 'user', text: question }]);
      setPrompt('');
      setLoading(true);
      try {
        const result = await askInventory(question, history);
        setMessages((prev) => [...prev, { id: `${Date.now()}-a`, role: 'assistant', result, question }]);
      } catch (err) {
        setMessages((prev) => [...prev, { id: `${Date.now()}-e`, role: 'assistant', error: err.message, question }]);
      } finally {
        setLoading(false);
        inputRef.current?.focus();
      }
    },
    [loading, messages]
  );

  const onKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      ask(prompt);
    }
  };

  const empty = messages.length === 0;

  return (
    <div className="flex h-full flex-col bg-slate-50">
      {/* Header */}
      <header className="z-20 flex items-center gap-3 border-b border-slate-200 bg-white/90 px-4 py-3 backdrop-blur sm:px-6">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white">
            <Boxes className="h-5 w-5" />
          </div>
          <div className="leading-tight">
            <p className="text-sm font-extrabold text-slate-900">Inventory Assistant</p>
            <p className="hidden text-[11px] text-slate-500 sm:block">Ask in plain English · live, read-only</p>
          </div>
        </div>

        <div className="ml-auto flex items-center gap-2 sm:gap-3">
          <ConnectionPill />

          <button
            type="button"
            role="switch"
            aria-checked={showDashboard}
            onClick={() => setShowDashboard((v) => !v)}
            className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 transition ${
              showDashboard ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50'
            }`}
          >
            <span className={`relative h-4 w-7 rounded-full transition ${showDashboard ? 'bg-white/30' : 'bg-slate-200'}`}>
              <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all ${showDashboard ? 'left-3.5' : 'left-0.5'}`} />
            </span>
            <span className="hidden md:inline">Show Optional Dashboard</span>
            <LayoutDashboard className="h-4 w-4 md:hidden" />
          </button>

          {isAdmin && (
            <Link to="/kiosk" className="hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 lg:flex" title="Open the kiosk UI">
              <Tablet className="h-4 w-4" /> Kiosk
            </Link>
          )}

          <div className="hidden text-right leading-tight sm:block">
            <p className="text-xs font-bold text-slate-800">{user?.name}</p>
            <p className="text-[10px] uppercase tracking-wide text-slate-400">{user?.role === 'admin' ? 'Admin' : 'Employee'}</p>
          </div>
          <button type="button" onClick={logout} className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 ring-1 ring-slate-200 hover:bg-slate-50" title="Sign out">
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      {showDashboard && <OptionalDashboard />}

      {/* Conversation */}
      <main ref={scrollRef} className="flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full max-w-4xl flex-col px-4 py-6 sm:px-6">
          {empty ? (
            <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
              <div className="mb-5 flex h-16 w-16 items-center justify-center rounded-3xl bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-lg shadow-brand-200">
                <Sparkles className="h-8 w-8" />
              </div>
              <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">What do you need from the inventory room?</h1>
              <p className="mt-2 max-w-xl text-sm text-slate-500">
                Type a question in plain English. It goes straight to the FastMCP server, which looks up live stock with read-only tools.
              </p>
              <div className="mt-6 flex max-w-2xl flex-wrap justify-center gap-2">
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => ask(ex)}
                    className="rounded-full bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm ring-1 ring-slate-200 transition hover:bg-brand-50 hover:text-brand-700 hover:ring-brand-200"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              {messages.map((m) =>
                m.role === 'user' ? (
                  <div key={m.id} className="flex justify-end">
                    <div className="max-w-[80%] rounded-2xl rounded-tr-md bg-brand-600 px-4 py-2.5 text-[15px] text-white shadow-sm">{m.text}</div>
                  </div>
                ) : (
                  <div key={m.id} className="animate-slide-up">
                    <AssistantMessage message={m} onRetry={() => ask(m.question)} />
                  </div>
                )
              )}
              {loading && (
                <div className="flex items-center gap-3 text-sm text-slate-500">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-100 text-brand-600">
                    <LoaderCircle className="h-5 w-5 animate-spin" />
                  </div>
                  Asking the FastMCP server…
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {/* Prompt bar */}
      <footer className="border-t border-slate-200 bg-white px-4 py-3 sm:px-6">
        <form
          className="mx-auto max-w-4xl"
          onSubmit={(e) => {
            e.preventDefault();
            ask(prompt);
          }}
        >
          {!empty && (
            <div className="no-scrollbar mb-2 flex gap-2 overflow-x-auto">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  disabled={loading}
                  onClick={() => ask(ex)}
                  className="shrink-0 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600 hover:bg-brand-50 hover:text-brand-700 disabled:opacity-50"
                >
                  {ex}
                </button>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm focus-within:border-brand-400 focus-within:ring-4 focus-within:ring-brand-100">
            <textarea
              ref={inputRef}
              rows={1}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={onKeyDown}
              maxLength={1000}
              placeholder="Ask about stock… e.g. “How many ESP32 boards are in stock?”"
              className="max-h-[140px] flex-1 resize-none bg-transparent px-2 py-2 text-[15px] outline-none placeholder:text-slate-400"
              aria-label="Inventory question"
            />
            <button type="submit" disabled={!prompt.trim() || loading} className="btn-primary h-11 w-11 shrink-0 rounded-xl p-0" aria-label="Send">
              {loading ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
            </button>
          </div>
          <p className="mt-1.5 text-center text-[11px] text-slate-400">
            Read-only · answers come from live inventory via MCP tools · stock changes happen at the inventory-room kiosk
          </p>
        </form>
      </footer>
    </div>
  );
}
