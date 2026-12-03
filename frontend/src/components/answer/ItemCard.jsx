import { CalendarClock, ClipboardList, History, MapPin, ShoppingCart, TriangleAlert, Truck } from 'lucide-react';
import { STATUS_LABEL, STATUS_STYLE, inr, isOut, num, shortDate, usd } from '../../lib/format';

function Mini({ label, value, detail, emphasis, tone = 'text-slate-900' }) {
  return (
    <div className={`min-w-0 rounded-xl px-2.5 py-2 ${emphasis ? 'bg-brand-50 ring-2 ring-brand-300' : 'bg-slate-50 ring-1 ring-slate-200'}`}>
      <p className="truncate text-[10px] font-bold uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`truncate text-lg font-extrabold leading-tight tabular-nums ${tone}`} title={String(value)}>
        {value}
      </p>
      {detail ? <p className="truncate text-[11px] text-slate-500" title={detail}>{detail}</p> : null}
    </div>
  );
}

function Row({ icon: Icon, label, children, emphasis, tone }) {
  return (
    <div className={`flex items-start gap-2 rounded-lg px-2 py-1 text-xs ${emphasis ? 'bg-brand-50' : ''} ${tone || ''}`}>
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
      <span className="w-[74px] shrink-0 font-semibold text-slate-500">{label}</span>
      <span className="min-w-0 flex-1 text-slate-700">{children}</span>
    </div>
  );
}

/**
 * Detail card for one inventory item under an answer. Shows quantity, unit cost and stock value as
 * mini boxes, then supplier, reorder suggestion, upcoming-order need, count history and location.
 * `focus` (chosen by Claude for the question) highlights the fields the question was about.
 */
export default function ItemCard({ device, focus = [] }) {
  const p = device.planning || {};
  const r = device.reorder || null;
  const f = new Set(focus);
  const out = isOut(device);
  const needsOrder = r ? r.needsOrdering : device.isLowStock;
  const unit = p.countUnit === 'packets' ? 'packets' : 'pcs';
  const hasCost = typeof p.unitCostUsd === 'number';
  const history = (p.stockHistory || []).filter((h) => h.qty !== null && h.qty !== undefined).slice(-4);
  const extras = Object.entries(device.extraFields || {}).filter(([, v]) => v !== '' && v !== null).slice(0, 3);

  const minis = [
    {
      key: 'quantity',
      node: (
        <Mini
          key="q"
          label={device.status === 'available' ? 'In stock' : 'On record'}
          value={`${num(device.quantity)}`}
          detail={p.stockAsOf ? `${unit} · ${shortDate(p.stockAsOf)}` : unit}
          emphasis={f.has('quantity')}
          tone={out ? 'text-red-600' : needsOrder ? 'text-amber-600' : 'text-slate-900'}
        />
      ),
    },
    hasCost && {
      key: 'cost',
      node: (
        <Mini
          key="c"
          label="Unit cost"
          value={usd(p.unitCostUsd)}
          detail={typeof p.unitCostInr === 'number' ? `${inr(p.unitCostInr)}${p.unitCostInrEstimated ? ' (est.)' : ''}` : ''}
          emphasis={f.has('cost')}
        />
      ),
    },
    hasCost && {
      key: 'value',
      node: (
        <Mini
          key="v"
          label="Stock value"
          value={usd(p.stockValueUsd)}
          detail={typeof p.stockValueInr === 'number' ? inr(p.stockValueInr) : ''}
          emphasis={f.has('value')}
        />
      ),
    },
  ].filter(Boolean);
  // Put the boxes the question is about first.
  const order = ['cost', 'value'].some((k) => f.has(k)) && !f.has('quantity') ? ['cost', 'value', 'quantity'] : ['quantity', 'cost', 'value'];
  minis.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));

  return (
    <div className={`flex flex-col gap-2.5 rounded-2xl border bg-white p-3.5 shadow-sm ${out ? 'border-red-200' : needsOrder ? 'border-amber-200' : 'border-slate-200'}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="line-clamp-2 text-sm font-bold leading-snug text-slate-900" title={device.deviceName}>
            {device.deviceName}
          </p>
          <p className="truncate text-[11px] text-slate-500" title={device.unitId}>
            {device.category} · <span className="font-mono">{device.unitId}</span>
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${STATUS_STYLE[device.status] || STATUS_STYLE.retired}`}>
            {STATUS_LABEL[device.status] || device.status}
          </span>
          {out ? (
            <span className="rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold text-white">Out of stock</span>
          ) : needsOrder ? (
            <span className="rounded-full bg-amber-400 px-2 py-0.5 text-[10px] font-bold text-amber-950">Reorder</span>
          ) : null}
        </div>
      </div>

      <div className={`grid gap-2 ${minis.length === 3 ? 'grid-cols-3' : minis.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
        {minis.map((m) => m.node)}
      </div>

      <div className="space-y-0.5">
        {p.supplier ? (
          <Row icon={Truck} label="Supplier" emphasis={f.has('supplier') || f.has('leadTime')}>
            {p.supplier}
            {p.leadTime ? <span className="text-slate-500"> · lead time {p.leadTime}</span> : null}
          </Row>
        ) : null}
        {r && (needsOrder || f.has('reorder')) ? (
          <Row icon={ShoppingCart} label="Reorder" emphasis={f.has('reorder')} tone={out ? 'text-red-700' : ''}>
            {needsOrder ? (
              <>
                order <strong>{num(r.suggestedOrderQty)}</strong>
                {typeof r.orderCostUsd === 'number' ? (
                  <>
                    {' '}→ <strong>{usd(r.orderCostUsd)}</strong> <span className="text-slate-500">({inr(r.orderCostInr)})</span>
                  </>
                ) : null}
                {r.arrivalIfOrderedToday ? <span className="text-slate-500"> · arrives ~{shortDate(r.arrivalIfOrderedToday)}</span> : null}
              </>
            ) : (
              <>reorder level {num(r.reorderLevel)} · not needed yet</>
            )}
          </Row>
        ) : null}
        {p.requirementKnown !== false && (p.upcomingRequirement > 0 || f.has('requirement')) && p.upcomingRequirement !== undefined ? (
          <Row icon={ClipboardList} label="Orders need" emphasis={f.has('requirement')} tone={p.shortage > 0 ? 'text-red-700' : ''}>
            {num(p.upcomingRequirement)} for upcoming orders
            {p.shortage > 0 ? (
              <>
                {' '}· <strong>short {num(p.shortage)}</strong>
                {typeof p.costToCoverShortageUsd === 'number' ? ` (${usd(p.costToCoverShortageUsd)})` : ''}
              </>
            ) : (
              ' · covered'
            )}
            {p.approvedQty > 0 ? <span className="text-slate-500"> · {num(p.approvedQty)} approved</span> : null}
          </Row>
        ) : null}
        {history.length >= 2 ? (
          <Row icon={History} label="Counts" emphasis={f.has('history')}>
            {history.map((h) => `${shortDate(h.date).replace(/ \d{4}$/, '')}: ${h.qty}`).join(' → ')}
          </Row>
        ) : p.stockAsOf && f.has('history') ? (
          <Row icon={CalendarClock} label="Counted" emphasis>
            {shortDate(p.stockAsOf)}
          </Row>
        ) : null}
        {device.location ? (
          <Row icon={MapPin} label="Location" emphasis={f.has('location')}>
            {device.location}
          </Row>
        ) : null}
        {!p.supplier && extras.length
          ? extras.map(([k, v]) => (
              <Row key={k} icon={ClipboardList} label={k}>
                {String(v)}
              </Row>
            ))
          : null}
        {(p.dataIssues || []).length ? (
          <Row icon={TriangleAlert} label="Sheet note" tone="text-amber-700">
            {p.dataIssues[0]}
          </Row>
        ) : null}
      </div>
    </div>
  );
}
