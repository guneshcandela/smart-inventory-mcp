import { Clock, Coins, Info, Package, ShoppingCart, TriangleAlert, Truck, Wallet } from 'lucide-react';
import { TONE } from '../../lib/format';

const KIND_ICON = {
  quantity: Package,
  cost: Coins,
  value: Wallet,
  order: ShoppingCart,
  time: Clock,
  supplier: Truck,
  alert: TriangleAlert,
  info: Info,
};

/**
 * The "info boxes" above an answer: one box per figure the question was about,
 * e.g. asking for a cost shows Unit cost / In stock / Stock value / Supplier boxes.
 */
export default function StatBoxes({ items = [], size = 'md', columns }) {
  if (!items.length) return null;
  const cols = columns || (items.length >= 4 ? 'sm:grid-cols-2 lg:grid-cols-4' : items.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2');
  return (
    <div className={`grid grid-cols-2 gap-2.5 ${cols}`}>
      {items.map((h, i) => {
        const tone = TONE[h.tone] || TONE.neutral;
        const Icon = KIND_ICON[h.kind] || Info;
        return (
          <div key={`${h.label}-${i}`} className={`flex min-w-0 flex-col rounded-2xl border p-3 shadow-sm ${tone.box}`}>
            <div className="flex items-center gap-2">
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${tone.icon}`}>
                <Icon className="h-4 w-4" />
              </span>
              <span className="truncate text-[11px] font-bold uppercase tracking-wide text-slate-500" title={h.label}>
                {h.label}
              </span>
            </div>
            <p
              className={`mt-2 font-extrabold leading-tight tabular-nums ${tone.value} ${
                String(h.value).length > 14 ? 'line-clamp-2 text-lg' : `truncate ${size === 'lg' ? 'text-3xl' : 'text-2xl'}`
              }`}
              title={h.value}
            >
              {h.value}
            </p>
            {h.detail ? (
              <p className="mt-0.5 line-clamp-2 text-xs text-slate-500" title={h.detail}>
                {h.detail}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
