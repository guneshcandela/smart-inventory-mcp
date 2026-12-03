import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Boxes,
  CircleCheck,
  CircleX,
  CircuitBoard,
  Cpu,
  Delete,
  FileSpreadsheet,
  Hash,
  Keyboard,
  Layers,
  LoaderCircle,
  LogOut,
  MapPin,
  Minus,
  Network,
  Package,
  PackageMinus,
  PackagePlus,
  Plus,
  Router,
  Search,
  Thermometer,
  TriangleAlert,
  Undo2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import api, { apiError, wsUrl } from '../api/axiosClient';
import ExcelUploadModal from '../components/ExcelUploadModal';
import CheckoutSheet from '../components/kiosk/CheckoutSheet';

const IDLE_RESET_MS = 90 * 1000;

const STATUSES = [
  { id: 'available', label: 'Available', cls: 'bg-emerald-600 text-white', soft: 'bg-emerald-100 text-emerald-800' },
  { id: 'in_use', label: 'In use', cls: 'bg-sky-600 text-white', soft: 'bg-sky-100 text-sky-800' },
  { id: 'deployed', label: 'Deployed', cls: 'bg-indigo-600 text-white', soft: 'bg-indigo-100 text-indigo-800' },
  { id: 'reserved', label: 'Reserved', cls: 'bg-violet-600 text-white', soft: 'bg-violet-100 text-violet-800' },
  { id: 'maintenance', label: 'Maintenance', cls: 'bg-amber-500 text-amber-950', soft: 'bg-amber-100 text-amber-900' },
  { id: 'faulty', label: 'Faulty', cls: 'bg-red-600 text-white', soft: 'bg-red-100 text-red-800' },
  { id: 'retired', label: 'Retired', cls: 'bg-slate-600 text-white', soft: 'bg-slate-200 text-slate-700' },
];
const STATUS_BY_ID = Object.fromEntries(STATUSES.map((s) => [s.id, s]));

const KEY_ROWS = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL-', 'ZXCVBNM_.'];

function categoryIcon(category = '') {
  const c = category.toLowerCase();
  if (c.includes('micro') || c.includes('controller') || c.includes('esp')) return Cpu;
  if (c.includes('router')) return Router;
  if (c.includes('switch')) return Network;
  if (c.includes('sensor')) return Thermometer;
  if (c.includes('access') || c.includes('wifi') || c.includes('wi-fi') || /\bap\b/.test(c)) return Wifi;
  if (c.includes('board') || c.includes('computer') || c.includes('sbc')) return CircuitBoard;
  return Package;
}

function isOut(d) {
  return d.quantity <= 0 && ['available', 'reserved'].includes(d.status);
}

function activityText(log) {
  const who = log.role === 'system' ? 'Excel sync' : log.personName || log.updatedByName || 'Someone';
  const n = Math.abs(log.delta || 0);
  const purpose = log.orderRef || (log.reasonLabel && !['stock_count', 'correction'].includes(log.reason) ? log.reasonLabel : '');
  switch (log.action) {
    case 'take_out':
      return `${who} took ${n} × ${log.deviceName}${purpose ? ` for ${purpose}` : ''}`;
    case 'restock':
      if (log.newStock) return `${who} restocked ${n} × ${log.deviceName} (${(log.reasonLabel || 'new stock').toLowerCase()})`;
      return `${who} returned ${n} × ${log.deviceName}${purpose ? ` from ${purpose}` : ''}`;
    case 'set_quantity':
      return `${who} set ${log.deviceName} to ${log.newQty}`;
    case 'status_change':
      return `${who} marked ${log.deviceName} ${STATUS_BY_ID[log.newStatus]?.label || log.newStatus}`;
    case 'import_create':
      return `${who} added ${log.deviceName} (${log.newQty})`;
    case 'import_update':
      return `${who} synced ${log.deviceName} (${log.previousQty}→${log.newQty})`;
    default:
      return `${who} updated ${log.deviceName}`;
  }
}

const timeOf = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/* ------------------------------------------------------------------ */
/* Small pieces                                                       */
/* ------------------------------------------------------------------ */

function LiveBadge({ state, clients }) {
  const map = {
    live: { text: 'LIVE WS', cls: 'bg-emerald-500 text-white', dot: 'bg-white', ping: true },
    connecting: { text: 'CONNECTING', cls: 'bg-white/20 text-white', dot: 'bg-white/70' },
    reconnecting: { text: 'RECONNECTING', cls: 'bg-amber-400 text-amber-950', dot: 'bg-amber-900' },
    offline: { text: 'OFFLINE', cls: 'bg-black/40 text-white', dot: 'bg-red-400' },
  };
  const s = map[state] || map.offline;
  return (
    <span className={`flex h-9 items-center gap-2 rounded-full px-3 text-xs font-black tracking-wider ${s.cls}`} title={state === 'live' ? `${clients} screen(s) connected` : 'WebSocket disconnected'}>
      {state === 'offline' ? (
        <WifiOff className="h-4 w-4" />
      ) : (
        <span className="relative flex h-2.5 w-2.5">
          {s.ping && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-75" />}
          <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${s.dot}`} />
        </span>
      )}
      {s.text}
    </span>
  );
}

function DeviceTile({ device, onOpen, flashing }) {
  const Icon = categoryIcon(device.category);
  const out = isOut(device);
  const status = STATUS_BY_ID[device.status];
  return (
    <button
      type="button"
      onClick={() => onOpen(device)}
      className={`relative flex min-h-[132px] select-none flex-col overflow-hidden rounded-3xl bg-white p-3 text-left shadow-[0_3px_0_0_rgba(0,0,0,0.08)] ring-2 transition active:scale-[0.97] ${
        out ? 'ring-red-300' : device.isLowStock ? 'ring-kiosk-amber' : 'ring-transparent'
      } ${flashing ? 'animate-flash' : ''}`}
    >
      {out && (
        <span className="absolute right-[-34px] top-[14px] rotate-45 bg-kiosk-red px-9 py-0.5 text-[10px] font-black tracking-wider text-white">
          OUT
        </span>
      )}
      <div className="flex items-start gap-2.5">
        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${out ? 'bg-red-50 text-kiosk-red' : 'bg-kiosk-cream text-kiosk-red'}`}>
          <Icon className="h-6 w-6" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[15px] font-extrabold leading-tight text-kiosk-ink">{device.deviceName}</p>
          <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
            {device.unitId}
            {device.hostname ? ` · ${device.hostname}` : ''}
          </p>
        </div>
      </div>
      <div className="mt-auto flex items-end justify-between gap-2 pt-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className={`w-fit rounded-full px-2 py-0.5 text-[11px] font-bold ${status?.soft || 'bg-slate-100'}`}>{status?.label || device.status}</span>
          {device.location && (
            <span className="flex items-center gap-1 truncate text-[11px] text-slate-500">
              <MapPin className="h-3 w-3 shrink-0" />
              {device.location}
            </span>
          )}
        </div>
        <div className="text-right">
          <p className={`text-4xl font-black leading-none tabular-nums ${out ? 'text-kiosk-red' : device.isLowStock ? 'text-amber-600' : 'text-kiosk-ink'}`}>
            {device.quantity}
          </p>
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{device.isLowStock && !out ? 'reorder' : 'in stock'}</p>
        </div>
      </div>
    </button>
  );
}

function OnScreenKeyboard({ value, onChange, onSubmit, onClose }) {
  const press = (k) => onChange(`${value}${k}`);
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 animate-slide-up border-t-4 border-kiosk-red bg-slate-200 p-2 pb-3 shadow-[0_-8px_24px_rgba(0,0,0,0.25)]">
      <div className="mx-auto flex max-w-[1000px] flex-col gap-1.5">
        {KEY_ROWS.map((row, i) => (
          <div key={row} className="flex gap-1.5">
            {row.split('').map((k) => (
              <button key={k} type="button" className="kiosk-key flex-1" onClick={() => press(k)}>
                {k}
              </button>
            ))}
            {i === KEY_ROWS.length - 1 && (
              <button type="button" className="kiosk-key flex-[1.6] bg-slate-300" onClick={() => onChange(value.slice(0, -1))} aria-label="Backspace">
                <Delete className="h-6 w-6" />
              </button>
            )}
          </div>
        ))}
        <div className="flex gap-1.5">
          <button type="button" className="kiosk-key flex-1 bg-slate-300 text-sm" onClick={onClose}>
            HIDE
          </button>
          <button type="button" className="kiosk-key flex-1 bg-slate-300 text-sm" onClick={() => onChange('')}>
            CLEAR
          </button>
          <button type="button" className="kiosk-key flex-[3] text-sm" onClick={() => press(' ')}>
            SPACE
          </button>
          <button type="button" className="kiosk-key flex-[1.6] bg-kiosk-red text-sm text-white" onClick={onSubmit}>
            FIND
          </button>
        </div>
      </div>
    </div>
  );
}

function NumPad({ initial, deviceName, busy, onCancel, onSubmit }) {
  const [value, setValue] = useState(String(initial ?? ''));
  const press = (k) => setValue((v) => (v === '0' ? k : `${v}${k}`).slice(0, 6));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2" role="dialog" aria-modal="true">
      <div className="w-full max-w-[380px] animate-slide-up rounded-3xl bg-white p-3 shadow-2xl">
        <p className="truncate px-1 text-xs font-bold uppercase tracking-wider text-slate-500">Set exact quantity · {deviceName}</p>
        <div className="my-2 flex h-14 items-center justify-end rounded-2xl bg-kiosk-cream px-4 text-4xl font-black tabular-nums text-kiosk-ink">
          {value || '0'}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
            <button key={k} type="button" className="kiosk-key min-h-[52px] bg-slate-100 text-2xl" onClick={() => press(k)}>
              {k}
            </button>
          ))}
          <button type="button" className="kiosk-key min-h-[52px] bg-slate-200 text-base" onClick={() => setValue('')}>
            C
          </button>
          <button type="button" className="kiosk-key min-h-[52px] bg-slate-100 text-2xl" onClick={() => press('0')}>
            0
          </button>
          <button type="button" className="kiosk-key min-h-[52px] bg-slate-200" onClick={() => setValue((v) => v.slice(0, -1))} aria-label="Backspace">
            <Delete className="h-6 w-6" />
          </button>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button type="button" onClick={onCancel} className="kiosk-tap bg-slate-100 text-base text-slate-700">
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || value === ''}
            onClick={() => onSubmit(Number(value))}
            className="kiosk-tap flex items-center justify-center gap-2 bg-kiosk-ink text-base text-white disabled:opacity-40"
          >
            {busy && <LoaderCircle className="h-5 w-5 animate-spin" />}
            Set quantity
          </button>
        </div>
      </div>
    </div>
  );
}

function ActionSheet({ device, busy, session, onClose, onDelta, onStatus, onExact, onEndSession }) {
  const Icon = categoryIcon(device.category);
  const out = isOut(device);
  const status = STATUS_BY_ID[device.status];

  const qtyButton = (delta, tone) => (
    <button
      key={delta}
      type="button"
      disabled={Boolean(busy) || (delta < 0 && device.quantity + delta < 0)}
      onClick={() => onDelta(delta)}
      className={`kiosk-tap flex min-h-[72px] flex-1 items-center justify-center gap-1 text-3xl shadow-[0_4px_0_0_rgba(0,0,0,0.25)] active:translate-y-[3px] active:shadow-none disabled:opacity-35 ${
        tone === 'out' ? 'bg-kiosk-red text-white' : 'bg-kiosk-green text-white'
      }`}
    >
      {busy === `delta:${delta}` ? <LoaderCircle className="h-7 w-7 animate-spin" /> : delta < 0 ? <Minus className="h-7 w-7" strokeWidth={3} /> : <Plus className="h-7 w-7" strokeWidth={3} />}
      {Math.abs(delta)}
    </button>
  );

  return (
    <div className="fixed inset-0 z-40 flex animate-fade-in flex-col bg-kiosk-cream" role="dialog" aria-modal="true" aria-label={device.deviceName}>
      <div className="flex h-14 shrink-0 items-center gap-2 bg-kiosk-ink px-2 text-white">
        <button type="button" onClick={onClose} className="flex h-12 items-center gap-1 rounded-2xl bg-white/10 px-3 text-sm font-bold active:scale-95">
          <ArrowLeft className="h-6 w-6" /> Back
        </button>
        <p className="min-w-0 flex-1 truncate px-2 text-lg font-extrabold">{device.deviceName}</p>
        <button type="button" onClick={onClose} className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/10 active:scale-95" aria-label="Close">
          <X className="h-6 w-6" />
        </button>
      </div>

      <div className="scroll-touch grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] gap-2.5 overflow-y-auto p-2.5">
        {/* Device info */}
        <div className="flex flex-col rounded-3xl bg-white p-3 shadow-sm">
          <div className="flex items-center gap-2">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-kiosk-cream text-kiosk-red">
              <Icon className="h-6 w-6" />
            </span>
            <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${status?.soft || 'bg-slate-100'}`}>{status?.label || device.status}</span>
            <span className="truncate text-xs font-semibold text-slate-500">{device.category}</span>
          </div>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
            <dt className="font-semibold text-slate-400">Key</dt>
            <dd className="truncate font-mono font-bold text-slate-700">{device.deviceKey}</dd>
            <dt className="font-semibold text-slate-400">Unit</dt>
            <dd className="truncate font-mono font-bold text-slate-700">{device.unitId}</dd>
            {device.hostname ? (
              <>
                <dt className="font-semibold text-slate-400">Host</dt>
                <dd className="truncate font-mono font-bold text-slate-700">{device.hostname}</dd>
              </>
            ) : null}
            <dt className="font-semibold text-slate-400">Where</dt>
            <dd className="truncate font-bold text-slate-700">{device.location || '—'}</dd>
          </dl>
          <div className="mt-auto pt-2 text-center">
            <p className={`text-7xl font-black leading-none tabular-nums ${out ? 'text-kiosk-red' : device.isLowStock ? 'text-amber-600' : 'text-kiosk-ink'}`}>{device.quantity}</p>
            <p className="mt-1 text-xs font-black uppercase tracking-widest text-slate-400">units on record</p>
            {(out || device.isLowStock) && (
              <p className={`mt-1.5 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold ${out ? 'bg-red-100 text-kiosk-red' : 'bg-amber-100 text-amber-800'}`}>
                <TriangleAlert className="h-3.5 w-3.5" />
                {out ? 'Out of stock - order now' : `Reorder now · reorder level ${device.lowStockThreshold}`}
              </p>
            )}
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-col gap-2">
          <div className="rounded-3xl bg-white p-2.5 shadow-sm">
            <p className="mb-1.5 flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-kiosk-red">
              <PackageMinus className="h-4 w-4 shrink-0" />
              <span className="whitespace-nowrap">{session?.personName ? 'Take out' : 'Collect / Take out'}</span>
              {session?.personName && (
                <button
                  type="button"
                  onClick={onEndSession}
                  className="ml-auto flex min-w-0 items-center gap-1 rounded-full bg-kiosk-cream px-2 py-0.5 text-[11px] normal-case tracking-normal text-kiosk-ink"
                  title="Tap to start fresh for someone else"
                >
                  <span className="truncate">
                    {session.personName}
                    {session.orderRef || session.reason ? ` · ${session.orderRef || session.reason}` : ''}
                  </span>
                  <X className="h-3.5 w-3.5 shrink-0" />
                </button>
              )}
            </p>
            <div className="flex gap-2">{[-1, -5].map((d) => qtyButton(d, 'out'))}</div>
          </div>
          <div className="rounded-3xl bg-white p-2.5 shadow-sm">
            <p className="mb-1.5 flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-kiosk-green">
              <PackagePlus className="h-4 w-4" /> Restock / Return
            </p>
            <div className="flex gap-2">{[1, 5].map((d) => qtyButton(d, 'in'))}</div>
          </div>
          <button type="button" disabled={Boolean(busy)} onClick={onExact} className="kiosk-tap flex items-center justify-center gap-2 bg-kiosk-ink text-base text-white disabled:opacity-40">
            <Hash className="h-5 w-5" /> Set exact quantity
          </button>
        </div>
      </div>

      {/* Status changes */}
      <div className="shrink-0 border-t border-black/5 bg-white px-2 py-2">
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
          <span className="shrink-0 px-1 text-[11px] font-black uppercase tracking-wider text-slate-400">Status</span>
          {STATUSES.map((s) => {
            const active = s.id === device.status;
            return (
              <button
                key={s.id}
                type="button"
                disabled={Boolean(busy) || active}
                onClick={() => onStatus(s.id)}
                className={`flex min-h-[48px] shrink-0 items-center gap-1.5 rounded-2xl px-3.5 text-sm font-extrabold transition active:scale-95 ${
                  active ? `${s.cls} ring-4 ring-black/10` : 'bg-slate-100 text-slate-700'
                }`}
              >
                {busy === `status:${s.id}` ? <LoaderCircle className="h-4 w-4 animate-spin" /> : active ? <CircleCheck className="h-4 w-4" /> : null}
                {s.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Kiosk                                                              */
/* ------------------------------------------------------------------ */

export default function KioskDashboard() {
  const { user, isAdmin, logout } = useAuth();

  const [devices, setDevices] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [categories, setCategories] = useState([]);
  const [lowCount, setLowCount] = useState(0);
  const [activeCategory, setActiveCategory] = useState('ALL');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selected, setSelected] = useState(null);
  const [checkout, setCheckout] = useState(null); // { mode: 'out' | 'in', delta }
  const [session, setSession] = useState(null); //   { personName, reason, orderRef, note } of the last take-out
  const [choices, setChoices] = useState({ reasons: [], people: [], orders: [] });
  const [busy, setBusy] = useState(null);
  const [numpadOpen, setNumpadOpen] = useState(false);
  const [showKeyboard, setShowKeyboard] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [toast, setToast] = useState(null);
  const [activity, setActivity] = useState([]);
  const [wsState, setWsState] = useState('connecting');
  const [wsClients, setWsClients] = useState(0);
  const [flashIds, setFlashIds] = useState({});
  const [clock, setClock] = useState(() => new Date());

  const toastTimer = useRef(null);
  const requestSeq = useRef(0);

  /* ---------- toasts ---------- */
  const showToast = useCallback((next) => {
    clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), ...next });
    toastTimer.current = setTimeout(() => setToast(null), next.undo ? 6000 : 4000);
  }, []);

  /* ---------- data loading ---------- */
  const loadDevices = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setListError('');
    try {
      const params = { limit: 200 };
      if (debouncedSearch.trim()) params.search = debouncedSearch.trim();
      if (activeCategory === 'LOW') params.lowStock = true;
      else if (activeCategory !== 'ALL') params.category = activeCategory;
      const { data } = await api.get('/kiosk/devices', { params });
      if (seq !== requestSeq.current) return;
      setDevices(data.devices);
      setTotal(data.total);
    } catch (err) {
      if (seq === requestSeq.current) setListError(apiError(err, 'Could not load devices'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [activeCategory, debouncedSearch]);

  const loadChoices = useCallback(async () => {
    try {
      const { data } = await api.get('/kiosk/reasons');
      setChoices(data);
    } catch {
      /* keep the previous lists */
    }
  }, []);

  useEffect(() => {
    loadChoices();
  }, [loadChoices]);

  const loadMeta = useCallback(async () => {
    try {
      const [cats, low, act] = await Promise.all([
        api.get('/kiosk/categories'),
        api.get('/kiosk/devices', { params: { lowStock: true, limit: 1 } }),
        api.get('/kiosk/activity', { params: { limit: 25 } }),
      ]);
      setCategories(cats.data.categories);
      setLowCount(low.data.total);
      setActivity(act.data.activity);
    } catch {
      /* non-critical */
    }
  }, []);

  useEffect(() => {
    loadDevices();
  }, [loadDevices]);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(id);
  }, [search]);

  useEffect(() => {
    const id = setInterval(() => setClock(new Date()), 15000);
    return () => clearInterval(id);
  }, []);

  /* ---------- live updates (WebSocket) ---------- */
  const flash = useCallback((id) => {
    setFlashIds((f) => ({ ...f, [id]: Date.now() }));
    setTimeout(() => setFlashIds((f) => {
      const next = { ...f };
      delete next[id];
      return next;
    }), 2600);
  }, []);

  const metaTimer = useRef(null);
  const applyDevice = useCallback(
    (device, log) => {
      setDevices((list) => list.map((d) => (d.id === device.id ? device : d)));
      setSelected((sel) => (sel && sel.id === device.id ? device : sel));
      if (log) setActivity((a) => [log, ...a.filter((x) => x.id !== log.id)].slice(0, 30));
      flash(device.id);
      clearTimeout(metaTimer.current);
      metaTimer.current = setTimeout(() => {
        api.get('/kiosk/devices', { params: { lowStock: true, limit: 1 } }).then(({ data }) => setLowCount(data.total)).catch(() => {});
        api.get('/kiosk/categories').then(({ data }) => setCategories(data.categories)).catch(() => {});
      }, 600);
    },
    [flash]
  );

  const wsHandler = useRef(() => {});
  wsHandler.current = (msg) => {
    if (msg.type === 'stock_update' && msg.payload?.device) {
      applyDevice(msg.payload.device, msg.payload.log);
    } else if (msg.type === 'reorder_alert' && msg.payload?.reorder) {
      // Sent once when a stock change takes an item down to its reorder level.
      const { device, reorder } = msg.payload;
      showToast({
        tone: 'error',
        text: reorder.outOfStock
          ? `${device.deviceName} is now OUT OF STOCK - procurement has been flagged`
          : `${device.deviceName} is running low: ${reorder.quantity} left (reorder level ${reorder.reorderLevel})`,
      });
    } else if (msg.type === 'inventory_import') {
      loadDevices();
      loadMeta();
      if (!showUpload) showToast({ tone: 'info', text: `Inventory synced from ${msg.payload.fileName}: ${msg.payload.inserted} new, ${msg.payload.updated} updated` });
    } else if (msg.type === 'presence' || msg.type === 'hello') {
      setWsClients(msg.payload?.clients ?? 0);
    }
  };

  useEffect(() => {
    let socket;
    let retry = 0;
    let retryTimer;
    let pingTimer;
    let stopped = false;

    const connect = () => {
      setWsState(retry ? 'reconnecting' : 'connecting');
      socket = new WebSocket(wsUrl());
      socket.onopen = () => {
        retry = 0;
        setWsState('live');
        pingTimer = setInterval(() => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ type: 'ping' })), 25000);
      };
      socket.onmessage = (event) => {
        try {
          wsHandler.current(JSON.parse(event.data));
        } catch {
          /* ignore malformed */
        }
      };
      socket.onclose = (event) => {
        clearInterval(pingTimer);
        if (stopped) return;
        if (event.code === 4401) {
          setWsState('offline');
          window.dispatchEvent(new CustomEvent('auth:expired'));
          return;
        }
        retry += 1;
        setWsState('reconnecting');
        retryTimer = setTimeout(connect, Math.min(15000, 1000 * 2 ** Math.min(retry, 4)));
      };
      socket.onerror = () => socket.close();
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      socket?.close();
    };
  }, []);

  /* ---------- idle reset (shared kiosk) ---------- */
  useEffect(() => {
    let timer;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        setSelected(null);
        setCheckout(null);
        setSession(null);
        setNumpadOpen(false);
        setShowKeyboard(false);
        setSearch('');
        setActiveCategory('ALL');
      }, IDLE_RESET_MS);
    };
    window.addEventListener('pointerdown', reset);
    window.addEventListener('keydown', reset);
    reset();
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerdown', reset);
      window.removeEventListener('keydown', reset);
    };
  }, []);

  /* ---------- stock actions ---------- */
  const sendUpdate = useCallback(
    async (device, body, busyKey, { allowUndo = false } = {}) => {
      setBusy(busyKey);
      try {
        const { data } = await api.patch(`/kiosk/devices/${device.id}/stock`, body);
        if (data.device) applyDevice(data.device, data.log);
        const undo =
          allowUndo && data.changed && body.delta
            ? () =>
                sendUpdate(
                  data.device,
                  {
                    delta: -body.delta,
                    personName: body.personName,
                    orderRef: body.orderRef,
                    reason: body.delta < 0 && body.reason ? body.reason : 'correction',
                    note: 'Undo from kiosk',
                  },
                  'undo'
                )
            : null;
        showToast({ tone: 'success', text: data.message, undo });
        return data;
      } catch (err) {
        if (err.response?.data?.device) applyDevice(err.response.data.device);
        showToast({ tone: 'error', text: apiError(err, 'Update failed') });
        return null;
      } finally {
        setBusy(null);
      }
    },
    [applyDevice, showToast]
  );

  // -1 / -5 / +1 / +5 open the checkout: who is taking it and for which order (returns: order optional).
  const onDelta = (delta) => {
    if (!selected) return;
    loadChoices();
    setCheckout({ mode: delta < 0 ? 'out' : 'in', delta });
  };
  const confirmCheckout = async (ctx) => {
    if (!selected || !checkout) return;
    const result = await sendUpdate(selected, { delta: checkout.delta, ...ctx }, `delta:${checkout.delta}`, { allowUndo: true });
    if (result) {
      // Remember who / which order, so the next items for the same order only need the confirm tap.
      setSession((prev) => (checkout.mode === 'out' ? ctx : { ...(prev || {}), personName: ctx.personName }));
      setCheckout(null);
    }
  };
  const onStatus = (status) => selected && sendUpdate(selected, { status, personName: session?.personName }, `status:${status}`);
  const onExact = async (quantity) => {
    if (!selected) return;
    const result = await sendUpdate(selected, { quantity, personName: session?.personName }, 'exact');
    if (result) setNumpadOpen(false);
  };

  /* ---------- lookup by deviceKey / unitId / hostname ---------- */
  const runLookup = useCallback(async () => {
    const q = search.trim();
    if (!q) return;
    setShowKeyboard(false);
    try {
      const { data } = await api.get('/kiosk/lookup', { params: { q } });
      if (data.devices.length === 1) {
        setSelected(data.devices[0]);
      } else if (data.devices.length === 0) {
        showToast({ tone: 'error', text: `No device found for “${q}”` });
      } else {
        setActiveCategory('ALL');
        setDebouncedSearch(q);
        showToast({ tone: 'info', text: `${data.devices.length} matches for “${q}” — tap one` });
      }
    } catch (err) {
      showToast({ tone: 'error', text: apiError(err, 'Lookup failed') });
    }
  }, [search, showToast]);

  const tickerItems = useMemo(() => activity.slice(0, 15), [activity]);
  const marqueeDuration = `${Math.max(25, tickerItems.length * 7)}s`;

  /* ------------------------------------------------------------------ */
  return (
    <div className="kiosk-mode flex h-full flex-col overflow-hidden bg-kiosk-cream">
      {/* Top bar */}
      <header className="flex h-14 shrink-0 items-center gap-2 bg-kiosk-red px-2 text-white shadow-md sm:px-3">
        <div className="flex items-center gap-2">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-kiosk-amber text-kiosk-ink">
            <Boxes className="h-6 w-6" />
          </span>
          <div className="leading-none">
            <p className="text-base font-black tracking-tight sm:text-lg">INVENTORY KIOSK</p>
            <p className="hidden text-[10px] font-bold uppercase tracking-widest text-white/70 min-[900px]:block">Tap · Collect · Restock</p>
          </div>
        </div>

        <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
          <LiveBadge state={wsState} clients={wsClients} />
          <span className="hidden h-9 items-center rounded-full bg-black/15 px-3 text-sm font-black tabular-nums min-[700px]:flex">
            {clock.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowUpload(true)}
              className="flex h-11 items-center gap-1.5 rounded-2xl bg-kiosk-amber px-3 text-sm font-black text-kiosk-ink shadow-[0_3px_0_0_rgba(0,0,0,0.25)] active:translate-y-[2px] active:shadow-none"
            >
              <FileSpreadsheet className="h-5 w-5" />
              <span className="hidden min-[760px]:inline">Sync Excel (.xlsx)</span>
              <span className="min-[760px]:hidden">Excel</span>
            </button>
          )}
          <div className="hidden max-w-[130px] flex-col items-end leading-tight min-[820px]:flex">
            <span className="truncate text-xs font-bold">{user?.name}</span>
            <span className="rounded bg-black/20 px-1.5 text-[9px] font-black uppercase tracking-widest">{user?.role}</span>
          </div>
          <button type="button" onClick={logout} className="flex h-11 w-11 items-center justify-center rounded-2xl bg-black/20 active:scale-95" aria-label="Sign out" title="Sign out">
            <LogOut className="h-5 w-5" />
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Category rail */}
        <nav className="no-scrollbar scroll-touch flex w-[104px] shrink-0 flex-col gap-1.5 overflow-y-auto border-r border-black/5 bg-white p-1.5 min-[1000px]:w-[140px]">
          {[{ category: 'ALL', label: 'All items', icon: Layers, count: categories.reduce((n, c) => n + c.records, 0) }]
            .concat(categories.map((c) => ({ category: c.category, label: c.category, icon: categoryIcon(c.category), count: c.records })))
            .concat([{ category: 'LOW', label: 'Need to order', icon: TriangleAlert, count: lowCount, warn: true }])
            .map(({ category, label, icon: Icon, count, warn }) => {
              const active = activeCategory === category;
              return (
                <button
                  key={category}
                  type="button"
                  onClick={() => {
                    setActiveCategory(category);
                    setSearch('');
                    setDebouncedSearch('');
                  }}
                  className={`relative flex min-h-[64px] shrink-0 flex-col items-center justify-center gap-1 rounded-2xl px-1 py-1.5 text-center transition active:scale-95 ${
                    active ? (warn ? 'bg-kiosk-amber text-kiosk-ink' : 'bg-kiosk-red text-white') : warn ? 'bg-amber-50 text-amber-800' : 'bg-slate-50 text-slate-700'
                  }`}
                >
                  <Icon className="h-6 w-6" />
                  <span className="line-clamp-2 text-[11px] font-extrabold leading-tight">{label}</span>
                  {count > 0 && (
                    <span className={`absolute right-1 top-1 min-w-[20px] rounded-full px-1 text-[10px] font-black ${active ? 'bg-white/30' : warn ? 'bg-amber-400 text-amber-950' : 'bg-slate-200'}`}>
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
        </nav>

        {/* Main area */}
        <main className="flex min-w-0 flex-1 flex-col">
          {/* Lookup bar */}
          <form
            className="flex shrink-0 items-center gap-2 p-2"
            onSubmit={(e) => {
              e.preventDefault();
              runLookup();
            }}
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-6 w-6 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onFocus={() => setShowKeyboard(true)}
                placeholder="Device key, Unit ID or hostname…"
                className="h-14 w-full rounded-2xl border-2 border-transparent bg-white pl-12 pr-12 text-lg font-bold text-kiosk-ink shadow-sm outline-none placeholder:text-base placeholder:font-semibold placeholder:text-slate-400 focus:border-kiosk-red"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setDebouncedSearch('');
                  }}
                  className="absolute right-1.5 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-slate-400 active:bg-slate-100"
                  aria-label="Clear search"
                >
                  <X className="h-6 w-6" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowKeyboard((v) => !v)}
              className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl shadow-sm active:scale-95 ${showKeyboard ? 'bg-kiosk-ink text-white' : 'bg-white text-kiosk-ink'}`}
              aria-label="Toggle on-screen keyboard"
            >
              <Keyboard className="h-7 w-7" />
            </button>
            <button type="submit" className="kiosk-tap h-14 shrink-0 bg-kiosk-red px-5 text-lg text-white shadow-[0_3px_0_0_rgba(0,0,0,0.25)]">
              FIND
            </button>
          </form>

          {/* Device grid */}
          <div className={`scroll-touch min-h-0 flex-1 overflow-y-auto px-2 ${showKeyboard ? 'pb-[300px]' : 'pb-2'}`}>
            <div className="mb-1.5 flex items-center justify-between px-1 text-xs font-bold text-slate-500">
              <span>
                {activeCategory === 'ALL' ? 'All items' : activeCategory === 'LOW' ? 'Need to order' : activeCategory}
                {debouncedSearch ? ` · “${debouncedSearch}”` : ''} · {total} record{total === 1 ? '' : 's'}
              </span>
              {loading && <LoaderCircle className="h-4 w-4 animate-spin" />}
            </div>
            {listError ? (
              <div className="flex flex-col items-center gap-2 rounded-3xl bg-white p-6 text-center">
                <CircleX className="h-8 w-8 text-kiosk-red" />
                <p className="font-bold">{listError}</p>
                <button type="button" onClick={loadDevices} className="kiosk-tap bg-kiosk-red px-6 text-white">
                  Retry
                </button>
              </div>
            ) : !loading && devices.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-3xl bg-white p-8 text-center text-slate-500">
                <Package className="h-10 w-10" />
                <p className="text-base font-bold">No devices here</p>
                {isAdmin && <p className="text-sm">Use “Sync Excel” to import the inventory sheet.</p>}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 min-[1000px]:grid-cols-3 min-[1400px]:grid-cols-4">
                {devices.map((d) => (
                  <DeviceTile key={d.id} device={d} onOpen={setSelected} flashing={Boolean(flashIds[d.id])} />
                ))}
              </div>
            )}
          </div>
        </main>
      </div>

      {/* Live activity ticker */}
      <footer className="flex h-10 shrink-0 items-center overflow-hidden bg-kiosk-ink text-white">
        <span className="flex h-full shrink-0 items-center gap-1.5 bg-kiosk-amber px-3 text-[11px] font-black uppercase tracking-wider text-kiosk-ink">
          <span className="h-2 w-2 animate-pulse rounded-full bg-kiosk-red" /> Room activity
        </span>
        <div className="relative min-w-0 flex-1 overflow-hidden">
          {tickerItems.length === 0 ? (
            <p className="px-3 text-sm text-white/60">No stock movements yet — collected items will appear here live.</p>
          ) : (
            <div className="flex w-max animate-marquee whitespace-nowrap" style={{ '--marquee-duration': marqueeDuration }}>
              {[0, 1].map((copy) => (
                <div key={copy} className="flex" aria-hidden={copy === 1}>
                  {tickerItems.map((log) => (
                    <span key={`${copy}-${log.id}`} className="flex items-center gap-2 px-5 text-sm">
                      <span className="font-mono text-xs text-kiosk-amber">{timeOf(log.timestamp)}</span>
                      <span className={log.action === 'take_out' ? 'text-red-300' : log.action === 'restock' ? 'text-emerald-300' : 'text-white'}>
                        {activityText(log)}
                      </span>
                      <span className="text-white/30">●</span>
                    </span>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </footer>

      {/* Overlays */}
      {showKeyboard && !selected && (
        <OnScreenKeyboard value={search} onChange={setSearch} onSubmit={runLookup} onClose={() => setShowKeyboard(false)} />
      )}

      {selected && (
        <ActionSheet
          device={selected}
          busy={busy}
          session={session}
          onEndSession={() => setSession(null)}
          onClose={() => {
            setSelected(null);
            setNumpadOpen(false);
          }}
          onDelta={onDelta}
          onStatus={onStatus}
          onExact={() => {
            setToast(null);
            setNumpadOpen(true);
          }}
        />
      )}

      {checkout && selected && (
        <CheckoutSheet
          mode={checkout.mode}
          device={selected}
          quantity={Math.abs(checkout.delta)}
          choices={choices}
          initial={session}
          busy={Boolean(busy)}
          onCancel={() => setCheckout(null)}
          onConfirm={confirmCheckout}
        />
      )}

      {numpadOpen && selected && (
        <NumPad initial={selected.quantity} deviceName={selected.deviceName} busy={busy === 'exact'} onCancel={() => setNumpadOpen(false)} onSubmit={onExact} />
      )}

      <ExcelUploadModal open={showUpload} onClose={() => setShowUpload(false)} onImported={() => { loadDevices(); loadMeta(); }} />

      {toast && (
        <div className={`pointer-events-none fixed inset-x-0 z-[60] flex justify-center px-3 ${selected ? 'top-1' : 'top-16'}`}>
          <div
            key={toast.id}
            className={`pointer-events-auto flex animate-slide-up items-center gap-3 rounded-2xl font-bold shadow-2xl ${
              selected ? 'max-w-[calc(100%-250px)] px-3 py-1.5 text-sm' : 'max-w-[680px] px-4 py-3 text-base'
            } ${
              toast.tone === 'error' ? 'bg-kiosk-red text-white' : toast.tone === 'info' ? 'bg-kiosk-ink text-white' : 'bg-kiosk-green text-white'
            }`}
            role="status"
          >
            {toast.tone === 'error' ? <TriangleAlert className="h-6 w-6 shrink-0" /> : toast.tone === 'info' ? <Wifi className="h-6 w-6 shrink-0" /> : <CircleCheck className="h-6 w-6 shrink-0" />}
            <span className={`min-w-0 ${selected ? 'line-clamp-2' : ''}`}>{toast.text}</span>
            {toast.undo && (
              <button
                type="button"
                onClick={() => {
                  const fn = toast.undo;
                  setToast(null);
                  fn();
                }}
                className="ml-1 flex min-h-[44px] shrink-0 items-center gap-1 rounded-xl bg-white/20 px-3 text-sm font-black active:scale-95"
              >
                <Undo2 className="h-4 w-4" /> UNDO
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
