/** Shared formatting for the Engineer portal and kiosk (money, quantities, dates, statuses). */

const usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const usdWhole = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const inrFmt = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const numFmt = new Intl.NumberFormat('en-IN');

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export const usd = (v, { whole = false } = {}) => (isNum(v) ? (whole || Math.abs(v) >= 10000 ? usdWhole : usdFmt).format(v) : '—');
export const inr = (v) => (isNum(v) ? inrFmt.format(v) : '—');
export const num = (v) => (isNum(v) ? numFmt.format(v) : '—');

/** "2026-12-14" -> "14 Dec 2026" */
export function shortDate(value) {
  if (!value) return '—';
  const d = new Date(String(value).length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function timeAgo(value) {
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return '';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export const STATUS_LABEL = {
  available: 'Available',
  in_use: 'In use',
  deployed: 'Deployed',
  reserved: 'Reserved',
  maintenance: 'Maintenance',
  faulty: 'Faulty',
  retired: 'Retired',
};

export const STATUS_STYLE = {
  available: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  in_use: 'bg-sky-50 text-sky-700 ring-sky-200',
  deployed: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  reserved: 'bg-violet-50 text-violet-700 ring-violet-200',
  maintenance: 'bg-amber-50 text-amber-800 ring-amber-200',
  faulty: 'bg-red-50 text-red-700 ring-red-200',
  retired: 'bg-slate-100 text-slate-600 ring-slate-200',
};

/** Tone -> tailwind classes for stat boxes. */
export const TONE = {
  good: { box: 'border-emerald-200 bg-emerald-50/60', value: 'text-emerald-700', icon: 'bg-emerald-100 text-emerald-700' },
  warning: { box: 'border-amber-200 bg-amber-50/70', value: 'text-amber-700', icon: 'bg-amber-100 text-amber-700' },
  danger: { box: 'border-red-200 bg-red-50/70', value: 'text-red-700', icon: 'bg-red-100 text-red-700' },
  info: { box: 'border-sky-200 bg-sky-50/60', value: 'text-sky-800', icon: 'bg-sky-100 text-sky-700' },
  neutral: { box: 'border-slate-200 bg-white', value: 'text-slate-900', icon: 'bg-brand-50 text-brand-700' },
};

/** True when the item is in-stock-type and at/below its reorder level, or out of stock. */
export const isOut = (d) => (d?.quantity ?? 0) <= 0 && ['available', 'reserved'].includes(d?.status);
