/**
 * Take-out register: WHO took WHAT out of the inventory room, WHEN, and FOR WHICH order / reason.
 * Replaces the paper log. Used by the kiosk (reason picker + validation), the Engineer dashboard and the
 * read-only MCP tool get_stock_movements (so Claude can answer "what was taken for the Ericsson order?").
 */
const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(__dirname, '..', 'config', 'kioskReasons.json');

/** Reasons the system sets itself; accepted by the API but not shown in the kiosk picker. */
const INTERNAL_REASONS = [
  { id: 'stock_count', label: 'Stock count', needsOrder: false },
  { id: 'correction', label: 'Correction / undo', needsOrder: false },
];

let cache = { mtimeMs: 0, data: null };

/** kioskReasons.json, re-read automatically when an admin edits it (no restart needed). */
function loadConfig() {
  try {
    const { mtimeMs } = fs.statSync(CONFIG_FILE);
    if (!cache.data || cache.mtimeMs !== mtimeMs) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      const reasons = (raw.reasons || [])
        .filter((r) => r && r.id && r.label)
        .map((r) => ({
          id: String(r.id),
          label: String(r.label),
          needsOrder: Boolean(r.needsOrder),
          needsNote: Boolean(r.needsNote),
          orderLabel: r.orderLabel ? String(r.orderLabel) : 'Order',
          use: ['in', 'out'].includes(r.use) ? r.use : 'both',
        }));
      cache = { mtimeMs, data: { reasons, people: (raw.people || []).map(String).filter(Boolean) } };
    }
  } catch (err) {
    if (!cache.data) {
      console.warn(`[kiosk] Could not read ${CONFIG_FILE}: ${err.message} - using built-in reasons`);
      cache.data = {
        reasons: [
          { id: 'customer_order', label: 'Customer order', needsOrder: true, needsNote: false, orderLabel: 'Customer / order no.' },
          { id: 'internal_order', label: 'Internal order', needsOrder: true, needsNote: false, orderLabel: 'Internal order / project' },
          { id: 'other', label: 'Other', needsOrder: false, needsNote: true, orderLabel: 'Order', use: 'both' },
          { id: 'new_stock', label: 'New stock arrived', needsOrder: false, needsNote: false, orderLabel: 'Order', use: 'in' },
        ],
        people: [],
      };
    }
  }
  return cache.data;
}

const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** "RAVI  kumar" -> "Ravi Kumar" (the kiosk keyboard types capitals). */
function personCase(name) {
  const n = clean(name, 60);
  if (!n) return '';
  return n === n.toUpperCase() || n === n.toLowerCase()
    ? n.toLowerCase().replace(/(^|[\s.'-])([a-z])/g, (m, sep, ch) => sep + ch.toUpperCase())
    : n;
}

/**
 * Validates who / why for one stock change.
 *   take-out (delta < 0) : reason required; order required when the reason needs one; note when needsNote
 *   return  (delta > 0)  : reason optional
 *   exact quantity       : reason defaults to "stock_count"
 * Returns { error } or { fields: { reason, reasonLabel, orderRef, personName } }.
 */
function movementContext({ delta = 0, hasQty = false, reason, orderRef, personName, note }) {
  const config = loadConfig();
  const all = [...config.reasons, ...INTERNAL_REASONS];
  let reasonId = clean(reason, 40);
  if (!reasonId && hasQty) reasonId = 'stock_count';
  const found = reasonId ? all.find((r) => r.id === reasonId || r.label.toLowerCase() === reasonId.toLowerCase()) : null;
  const order = clean(orderRef, 80);
  // Only names given at the kiosk are stored (the register falls back to the signed-in account when blank).
  const person = personCase(personName);

  if (reasonId && !found) {
    return { error: `Unknown reason "${reasonId}". Use one of: ${config.reasons.map((r) => r.id).join(', ')}` };
  }
  if (found && found.use === 'in' && delta < 0) return { error: `"${found.label}" is only for stock coming in` };
  if (delta < 0) {
    if (!found) return { error: 'Choose what the items are for (order or reason) before taking them out' };
    if (found.needsOrder && !order) return { error: `Enter the ${found.orderLabel.toLowerCase()} for "${found.label}"` };
    if (found.needsNote && !clean(note, 500)) return { error: `Describe the reason for "${found.label}"` };
  }
  return {
    fields: {
      reason: found ? found.id : '',
      reasonLabel: found ? found.label : '',
      orderRef: order,
      personName: person,
      newStock: Boolean(found && found.use === 'in' && delta > 0),
    },
  };
}

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const loose = (text) =>
  new RegExp(
    String(text)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .split('')
      .map(escapeRegex)
      .join('[\\s\\-_./()#]*'),
    'i'
  );

/**
 * Register report for a period: totals, per order, per item, per person and the latest entries.
 * options: { days=30, action='take_out'|'return'|'all', order, reason, person, search, limit=50 }
 * 'return' covers everything coming back in; new-stock deliveries are counted separately as received.
 */
async function movementReport(options = {}) {
  const Device = require('../models/Device');
  const StockLog = require('../models/StockLog');

  const days = Math.min(Math.max(Number.parseInt(options.days, 10) || 30, 1), 3650);
  const since = new Date(Date.now() - days * 86400000);
  const action = ['take_out', 'return', 'all'].includes(options.action) ? options.action : 'all';
  const limit = Math.min(Math.max(Number.parseInt(options.limit, 10) || 50, 1), 500);

  const filter = { timestamp: { $gte: since }, source: 'kiosk', action: { $in: ['take_out', 'restock'] } };
  if (action === 'take_out') filter.action = 'take_out';
  if (action === 'return') filter.action = 'restock';
  const and = [];
  if (options.order && clean(options.order, 80)) and.push({ orderRef: loose(options.order) });
  if (options.person && clean(options.person, 60)) and.push({ personName: loose(options.person) });
  if (options.reason && clean(options.reason, 40)) {
    const r = clean(options.reason, 40);
    and.push({ $or: [{ reason: r }, { reasonLabel: new RegExp(escapeRegex(r), 'i') }] });
  }
  let matchedItems = null;
  if (options.search && clean(options.search, 80)) {
    const { devices } = await Device.smartSearch(options.search, { limit: 50, lean: true });
    matchedItems = devices.map((d) => d.deviceName);
    and.push({ deviceId: { $in: devices.map((d) => d._id) } });
  }
  if (and.length) filter.$and = and;

  const logs = await StockLog.find(filter).sort({ timestamp: -1 }).limit(5000).lean();

  const totals = { takeOuts: 0, unitsOut: 0, returns: 0, unitsReturned: 0, deliveries: 0, unitsReceived: 0, people: 0, orders: 0, items: 0 };
  const byOrder = new Map();
  const byItem = new Map();
  const byPerson = new Map();

  logs.forEach((l) => {
    const qty = Math.abs(l.delta || 0);
    const out = l.action === 'take_out';
    const received = !out && Boolean(l.newStock);
    const bucket = out ? 'unitsOut' : received ? 'unitsReceived' : 'unitsReturned';
    if (out) {
      totals.takeOuts += 1;
      totals.unitsOut += qty;
    } else if (received) {
      totals.deliveries += 1;
      totals.unitsReceived += qty;
    } else {
      totals.returns += 1;
      totals.unitsReturned += qty;
    }
    const orderKey = l.orderRef || l.reasonLabel || (out ? 'No reason recorded' : 'Returns - no order given');
    const o = byOrder.get(orderKey) || {
      order: orderKey,
      orderRef: l.orderRef || '',
      reason: l.reasonLabel || '',
      unitsOut: 0,
      unitsReturned: 0,
      unitsReceived: 0,
      items: new Map(),
      people: new Set(),
      firstAt: l.timestamp,
      lastAt: l.timestamp,
    };
    o[bucket] += qty;
    const oi = o.items.get(l.deviceName) || { deviceName: l.deviceName, unitId: l.unitId, unitsOut: 0, unitsReturned: 0, unitsReceived: 0 };
    oi[bucket] += qty;
    o.items.set(l.deviceName, oi);
    if (l.personName) o.people.add(l.personName);
    if (l.timestamp < o.firstAt) o.firstAt = l.timestamp;
    if (l.timestamp > o.lastAt) o.lastAt = l.timestamp;
    byOrder.set(orderKey, o);

    const it = byItem.get(l.unitId) || { deviceName: l.deviceName, unitId: l.unitId, unitsOut: 0, unitsReturned: 0, unitsReceived: 0, orders: new Set(), stockNow: l.newQty };
    it[bucket] += qty;
    it.orders.add(orderKey);
    byItem.set(l.unitId, it);

    const personKey = l.personName || l.updatedByName || 'Unknown';
    const p = byPerson.get(personKey) || { personName: personKey, takeOuts: 0, unitsOut: 0, returns: 0, lastAt: l.timestamp };
    if (out) {
      p.takeOuts += 1;
      p.unitsOut += qty;
    } else p.returns += 1;
    byPerson.set(personKey, p);
  });

  totals.people = byPerson.size;
  totals.orders = Array.from(byOrder.values()).filter((o) => o.orderRef).length;
  totals.items = byItem.size;

  return {
    period: { days, from: since.toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) },
    filters: {
      action,
      order: options.order || null,
      reason: options.reason || null,
      person: options.person || null,
      search: options.search || null,
      ...(matchedItems ? { matchedItems } : {}),
    },
    totals,
    byOrder: Array.from(byOrder.values())
      .sort((a, b) => b.lastAt - a.lastAt)
      .slice(0, 50)
      .map((o) => ({
        ...o,
        net: o.unitsOut - o.unitsReturned,
        items: Array.from(o.items.values()).sort((a, b) => b.unitsOut - a.unitsOut),
        people: Array.from(o.people),
      })),
    byItem: Array.from(byItem.values())
      .sort((a, b) => b.unitsOut - a.unitsOut)
      .slice(0, 50)
      .map((i) => ({ ...i, net: i.unitsOut - i.unitsReturned, orders: Array.from(i.orders) })),
    byPerson: Array.from(byPerson.values()).sort((a, b) => b.unitsOut - a.unitsOut),
    movements: logs.slice(0, limit).map((l) => ({
      id: String(l._id),
      at: l.timestamp,
      type: l.action === 'take_out' ? 'take out' : l.newStock ? 'new stock' : 'return',
      quantity: Math.abs(l.delta || 0),
      deviceName: l.deviceName,
      unitId: l.unitId,
      personName: l.personName || l.updatedByName,
      reason: l.reasonLabel || '',
      orderRef: l.orderRef || '',
      note: l.note || '',
      stockAfter: l.newQty,
    })),
    truncated: logs.length > limit,
  };
}

/** Pick lists for the kiosk: reasons, staff names (configured + recently used) and order suggestions. */
async function kioskChoices() {
  const StockLog = require('../models/StockLog');
  const { UpcomingOrder } = require('../models/PlanningRecord');
  const config = loadConfig();
  const since = new Date(Date.now() - 180 * 86400000);

  const [recentPeople, recentOrders, upcoming] = await Promise.all([
    StockLog.aggregate([
      { $match: { personName: { $nin: [null, ''] }, timestamp: { $gte: since } } },
      { $group: { _id: '$personName', last: { $max: '$timestamp' } } },
      { $sort: { last: -1 } },
      { $limit: 40 },
    ]),
    StockLog.aggregate([
      { $match: { orderRef: { $nin: [null, ''] }, timestamp: { $gte: since } } },
      { $sort: { timestamp: 1 } },
      { $group: { _id: '$orderRef', reason: { $last: '$reason' }, last: { $max: '$timestamp' } } },
      { $sort: { last: -1 } },
      { $limit: 20 },
    ]),
    UpcomingOrder.find({}).sort({ sourceRow: 1 }).limit(30).lean(),
  ]);

  const people = [];
  const seenPeople = new Set();
  [...recentPeople.map((p) => p._id), ...config.people].forEach((n) => {
    const key = String(n).toLowerCase();
    if (n && !seenPeople.has(key)) {
      seenPeople.add(key);
      people.push(n);
    }
  });

  const orders = [];
  const seenOrders = new Set();
  const addOrder = (ref, extra) => {
    const r = clean(ref, 80);
    const key = r.toLowerCase();
    if (r && !seenOrders.has(key)) {
      seenOrders.add(key);
      orders.push({ ref: r, ...extra });
    }
  };
  recentOrders.forEach((o) => addOrder(o._id, { source: 'recent', reason: o.reason || '' }));
  // "Probable upcoming orders" from the planning sheet, e.g. "Ericsson - TR398v4 Testbed"
  const short = (t) => (t.length > 48 ? `${t.slice(0, 47).trim()}…` : t);
  upcoming.forEach((o) => {
    const who = clean(o.customer, 40) || clean(o.owner, 40);
    const what = clean(o.purpose, 60) || clean(o.requirement, 60);
    if (!who && !what) return;
    addOrder(short([who, what].filter(Boolean).join(' - ')), {
      source: 'planning',
      reason: o.customer ? 'customer_order' : 'internal_order',
      detail: [o.requirement, o.owner && `owner ${o.owner}`].filter(Boolean).join(' · '),
    });
  });

  return { reasons: config.reasons, people, orders };
}

module.exports = { loadConfig, movementContext, movementReport, kioskChoices, personCase };
