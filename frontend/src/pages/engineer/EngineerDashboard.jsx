import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, ArrowRight, ClipboardList, LoaderCircle, PackageMinus, RefreshCw, ShoppingCart, Sparkles, User, Wallet } from 'lucide-react';
import api, { apiError } from '../../api/axiosClient';
import StatBoxes from '../../components/answer/StatBoxes';
import { inr, num, shortDate, timeAgo, usd } from '../../lib/format';

function Panel({ title, icon: Icon, ask, children, className = '' }) {
  const navigate = useNavigate();
  return (
    <section className={`flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white shadow-sm ${className}`}>
      <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
        <Icon className="h-4 w-4 text-brand-600" />
        <h2 className="text-sm font-bold text-slate-800">{title}</h2>
        {ask && (
          <button
            type="button"
            onClick={() => navigate('/engineer', { state: { ask } })}
            className="ml-auto inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-semibold text-brand-700 hover:bg-brand-100"
            title={ask}
          >
            <Sparkles className="h-3 w-3" /> Ask Claude
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 p-4">{children}</div>
    </section>
  );
}

const ACTION_TEXT = {
  take_out: (l) => `took ${Math.abs(l.delta)} ×`,
  restock: (l) => `${l.newStock ? 'restocked' : 'returned'} ${Math.abs(l.delta)} ×`,
  set_quantity: (l) => `set to ${l.newQty}`,
  status_change: (l) => `marked ${l.newStatus}`,
  import_create: () => 'imported',
  import_update: (l) => `synced ${l.previousQty}→${l.newQty}`,
};

/** ENGINEER PORTAL · Dashboard: read-only KPIs, value, reorder list, shortages and recent movements. */
export default function EngineerDashboard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [summary, value, reorder, procurement, activity, register] = await Promise.all([
        api.get('/dashboard/summary'),
        api.get('/dashboard/stock-value'),
        api.get('/dashboard/reorder'),
        api.get('/dashboard/procurement'),
        api.get('/dashboard/activity', { params: { limit: 12 } }),
        api.get('/dashboard/movements', { params: { days: 30, limit: 15 } }),
      ]);
      setData({
        register: register.data,
        summary: summary.data,
        value: value.data,
        reorder: reorder.data,
        procurement: procurement.data,
        activity: activity.data.activity || [],
        loadedAt: new Date(),
      });
    } catch (err) {
      setError(apiError(err, 'Could not load the dashboard'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (!data) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-slate-500">
        {error ? (
          <div className="text-center">
            <p className="font-semibold text-red-700">{error}</p>
            <button type="button" onClick={load} className="btn-ghost mt-3">
              <RefreshCw className="h-4 w-4" /> Retry
            </button>
          </div>
        ) : (
          <span className="flex items-center gap-2">
            <LoaderCircle className="h-5 w-5 animate-spin" /> Loading dashboard…
          </span>
        )}
      </div>
    );
  }

  const t = data.summary.totals || {};
  const v = data.value.empty ? null : data.value.totals || {};
  const groups = data.value.empty ? [] : (data.value.groups || []).filter((g) => g.stockValueUsd > 0).slice(0, 10);
  const maxValue = Math.max(1, ...groups.map((g) => g.stockValueUsd));
  const pt = data.procurement.empty ? null : data.procurement.totals || {};
  const shortages = data.procurement.empty ? [] : (data.procurement.shortages || []).slice(0, 8);
  const reorderRows = (data.reorder.devices || []).slice(0, 15);

  const kpis = [
    { label: 'Total units', value: num(t.totalUnits), detail: `${num(t.deviceRecords)} items · ${num(t.categoryCount)} categories`, kind: 'quantity', tone: 'neutral' },
    v && { label: 'Stock value', value: usd(v.stockValueUsd, { whole: true }), detail: inr(v.stockValueInr), kind: 'value', tone: 'info' },
    {
      label: 'Need to order',
      value: num(data.reorder.count),
      detail: data.reorder.estimatedOrderCostUsd ? `≈ ${usd(data.reorder.estimatedOrderCostUsd, { whole: true })} to reorder` : 'at or below reorder level',
      kind: 'order',
      tone: data.reorder.count ? 'warning' : 'good',
    },
    { label: 'Out of stock', value: num(data.reorder.outOfStockCount ?? t.outOfStockCount), detail: '', kind: 'alert', tone: (data.reorder.outOfStockCount ?? t.outOfStockCount) ? 'danger' : 'good' },
    pt && {
      label: 'Short for orders',
      value: num(pt.itemsShort),
      detail: pt.itemsShort ? `${num(pt.unitsShort)} units · ${usd(pt.costToCoverShortagesUsd, { whole: true })} to cover` : 'upcoming orders covered',
      kind: 'order',
      tone: pt.itemsShort ? 'danger' : 'good',
    },
    {
      label: 'Taken out (7 days)',
      value: num(data.summary.takeOutsLast7Days?.unitsOut ?? 0),
      detail: (() => {
        const w = data.summary.takeOutsLast7Days || {};
        const n = w.takeOuts ?? 0;
        const o = w.orders ?? 0;
        return `${num(n)} take-out${n === 1 ? '' : 's'} · ${num(o)} order${o === 1 ? '' : 's'}`;
      })(),
      kind: 'quantity',
      tone: 'neutral',
    },
  ].filter(Boolean);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl space-y-4 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h1 className="text-xl font-extrabold text-slate-900">Inventory dashboard</h1>
            <p className="text-xs text-slate-500">Read-only · live from the Inventory Backend · updated {timeAgo(data.loadedAt)}</p>
          </div>
          <button type="button" onClick={load} disabled={loading} className="btn-ghost ml-auto px-3 py-2 text-xs">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>

        <StatBoxes items={kpis} columns="sm:grid-cols-3 xl:grid-cols-6" />

        <Panel title="Take-out register · last 30 days" icon={PackageMinus} ask="What was taken out this month, by whom and for which orders?">
          {data.register.byOrder?.length ? (
            <div className="grid gap-4 lg:grid-cols-[1.1fr_1fr]">
              <ul className="divide-y divide-slate-100">
                {data.register.byOrder.slice(0, 8).map((o) => (
                  <li key={o.order} className="py-2.5">
                    <div className="flex items-center gap-2">
                      <p className="min-w-0 flex-1 truncate text-sm font-bold text-slate-800" title={o.order}>
                        {o.order}
                      </p>
                      {o.reason && o.reason !== o.order ? (
                        <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">{o.reason}</span>
                      ) : null}
                      <span className="shrink-0 text-sm font-extrabold tabular-nums text-slate-900">
                        {o.unitsOut ? `${num(o.unitsOut)} out` : o.unitsReceived ? `+${num(o.unitsReceived)} in` : `+${num(o.unitsReturned)} back`}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-slate-500">
                      {o.items.filter((i) => i.unitsOut).slice(0, 4).map((i) => `${i.unitsOut} × ${i.deviceName}`).join(', ') ||
                        (o.unitsReceived
                          ? o.items.filter((i) => i.unitsReceived).slice(0, 4).map((i) => `${i.unitsReceived} × ${i.deviceName}`).join(', ')
                          : 'returns only')}
                      {o.unitsReturned ? ` · ${num(o.unitsReturned)} returned` : ''}
                    </p>
                    <p className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-400">
                      <User className="h-3 w-3" /> {o.people.join(', ') || '—'} · last {timeAgo(o.lastAt)}
                    </p>
                  </li>
                ))}
              </ul>
              <div className="-my-1 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-[10px] uppercase tracking-wide text-slate-400">
                    <tr>
                      <th className="py-1.5 pr-2 font-semibold">When</th>
                      <th className="py-1.5 pr-2 font-semibold">Who</th>
                      <th className="py-1.5 pr-2 font-semibold">Item</th>
                      <th className="py-1.5 pr-2 text-right font-semibold">Qty</th>
                      <th className="py-1.5 font-semibold">For</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.register.movements.map((m) => (
                      <tr key={m.id}>
                        <td className="whitespace-nowrap py-1.5 pr-2 text-slate-400">{timeAgo(m.at)}</td>
                        <td className="max-w-[90px] truncate py-1.5 pr-2 font-semibold text-slate-700">{m.personName}</td>
                        <td className="max-w-[160px] truncate py-1.5 pr-2 text-slate-700" title={m.deviceName}>{m.deviceName}</td>
                        <td className={`py-1.5 pr-2 text-right font-bold tabular-nums ${m.type === 'take out' ? 'text-red-600' : 'text-emerald-600'}`}>
                          {m.type === 'take out' ? '−' : '+'}
                          {m.quantity}
                        </td>
                        <td className="max-w-[150px] truncate py-1.5 text-slate-500" title={m.orderRef || m.reason}>{m.orderRef || m.reason || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <p className="text-sm text-slate-500">Nothing taken out at the kiosk in the last 30 days.</p>
          )}
        </Panel>

        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="Stock value by category" icon={Wallet} ask="Which categories hold the most stock value, and how much of it is idle?">
            {groups.length ? (
              <div className="space-y-2">
                {groups.map((g) => (
                  <div key={g.category || g.supplier} className="grid grid-cols-[140px_1fr_auto] items-center gap-3 text-xs">
                    <span className="truncate font-medium text-slate-700" title={g.category || g.supplier}>
                      {g.category || g.supplier}
                    </span>
                    <span className="h-2.5 overflow-hidden rounded-full bg-slate-100">
                      <span className="block h-full rounded-full bg-brand-500" style={{ width: `${(g.stockValueUsd / maxValue) * 100}%` }} />
                    </span>
                    <span className="text-right font-bold tabular-nums text-slate-800">{usd(g.stockValueUsd, { whole: true })}</span>
                  </div>
                ))}
                {v?.idleStockValueUsd ? (
                  <p className="pt-2 text-xs text-slate-500">
                    {usd(v.idleStockValueUsd, { whole: true })} of stock ({num(v.idleItems)} items) has no upcoming requirement.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-slate-500">No cost data yet - import the inventory workbook with Sync Excel.</p>
            )}
          </Panel>

          <Panel title="Short for upcoming orders" icon={ClipboardList} ask="Which items are short for upcoming orders and what will it cost to cover them?">
            {shortages.length ? (
              <ul className="divide-y divide-slate-100">
                {shortages.map((s) => (
                  <li key={s.unitId} className="flex items-center gap-3 py-2 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-slate-800">{s.name}</p>
                      <p className="truncate text-xs text-slate-500">
                        need {num(s.upcomingRequirement)} · have {num(s.stockInHand)}
                        {s.approvedQty ? ` · ${num(s.approvedQty)} approved` : ''}
                        {s.supplier ? ` · ${s.supplier}` : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-extrabold text-red-600">−{num(s.shortage)}</p>
                      <p className="text-[11px] text-slate-500">{usd(s.costToCoverShortageUsd)}</p>
                    </div>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${s.stillShortAfterApproved > 0 ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'}`}>
                      {s.stillShortAfterApproved > 0 ? 'not covered' : 'covered'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">{data.procurement.empty ? 'No planning sheet imported yet.' : 'Nothing is short for upcoming orders.'}</p>
            )}
          </Panel>
        </div>

        <Panel title={`Reorder list (${num(data.reorder.count)})`} icon={ShoppingCart} ask="What do we need to order first, from which suppliers, and what will it cost?">
          {reorderRows.length ? (
            <div className="-m-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-2 font-semibold">Item</th>
                    <th className="px-4 py-2 text-right font-semibold">In stock</th>
                    <th className="px-4 py-2 text-right font-semibold">Reorder at</th>
                    <th className="px-4 py-2 text-right font-semibold">Order</th>
                    <th className="px-4 py-2 font-semibold">Supplier</th>
                    <th className="px-4 py-2 text-right font-semibold">Order cost</th>
                    <th className="px-4 py-2 text-right font-semibold">Arrives</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reorderRows.map((d) => {
                    const r = d.reorder || {};
                    return (
                      <tr key={d.id || d.unitId} className="hover:bg-slate-50/70">
                        <td className="max-w-[280px] truncate px-4 py-2 font-medium text-slate-800" title={d.deviceName}>
                          {d.deviceName}
                          <span className="block truncate text-[11px] font-normal text-slate-400">{d.category}</span>
                        </td>
                        <td className={`px-4 py-2 text-right font-bold tabular-nums ${d.quantity <= 0 ? 'text-red-600' : 'text-amber-600'}`}>{num(d.quantity)}</td>
                        <td className="px-4 py-2 text-right tabular-nums text-slate-600">{num(r.reorderLevel)}</td>
                        <td className="px-4 py-2 text-right font-semibold tabular-nums text-slate-800">{num(r.suggestedOrderQty)}</td>
                        <td className="max-w-[180px] truncate px-4 py-2 text-slate-600">{r.supplier || '—'}</td>
                        <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums text-slate-800">
                          {typeof r.orderCostUsd === 'number' ? usd(r.orderCostUsd) : '—'}
                          {typeof r.orderCostInr === 'number' ? <span className="block text-[11px] text-slate-400">{inr(r.orderCostInr)}</span> : null}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2 text-right text-slate-600">{r.arrivalIfOrderedToday ? shortDate(r.arrivalIfOrderedToday) : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {data.reorder.count > reorderRows.length && (
                <p className="px-4 py-2 text-xs text-slate-500">Showing {reorderRows.length} of {num(data.reorder.count)} - out-of-stock items first.</p>
              )}
            </div>
          ) : (
            <p className="text-sm text-slate-500">Nothing needs ordering right now.</p>
          )}
        </Panel>

        <Panel title="Recent stock movements" icon={Activity}>
          {data.activity.length ? (
            <ul className="divide-y divide-slate-100">
              {data.activity.map((l) => (
                <li key={l.id} className="flex items-center gap-3 py-2 text-sm">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${l.action === 'take_out' ? 'bg-red-500' : l.action === 'restock' ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                  <span className="min-w-0 flex-1 truncate">
                    <strong className="font-semibold text-slate-800">{l.personName || l.updatedByName}</strong>{' '}
                    <span className="text-slate-600">{(ACTION_TEXT[l.action] || (() => 'updated'))(l)}</span>{' '}
                    <span className="text-slate-800">{l.deviceName}</span>
                    {l.orderRef || (l.reasonLabel && !['stock_count', 'correction'].includes(l.reason)) ? (
                      <span className="text-slate-500"> · {l.orderRef || l.reasonLabel}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-xs text-slate-400">{timeAgo(l.timestamp)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">No stock movements yet.</p>
          )}
          <Link to="/kiosk" className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">
            Stock is changed at the inventory-room kiosk <ArrowRight className="h-3 w-3" />
          </Link>
        </Panel>
      </div>
    </div>
  );
}
