/**
 * Reorder rule, shared by the kiosk (live alerts) and the read-only MCP routes (reorder list).
 *
 *   needs ordering   : in-stock status (available / reserved) and quantity <= reorder level
 *   reorder level    : the item's "Reorder Level" from the sheet (stored as lowStockThreshold),
 *                      else LOW_STOCK_DEFAULT_THRESHOLD from backend/.env (default 5)
 *   suggested order  : the sheet's "Order Qty" when given, else enough to get back to 2 x reorder level
 */
const Device = require('../models/Device');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function addDays(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function reorderLevel(device) {
  return Number.isFinite(device.lowStockThreshold) ? device.lowStockThreshold : Device.defaultLowStockThreshold();
}

function needsOrdering(device) {
  return Device.STOCK_STATUSES.includes(device.status) && device.quantity <= reorderLevel(device);
}

/** Order suggestion for one device (plain object or mongoose doc). */
function reorderInfo(device) {
  const d = typeof device.toJSON === 'function' ? device.toJSON() : device;
  const p = d.planning || {};
  const level = reorderLevel(d);
  const qty = Number(d.quantity) || 0;
  const suggested = Number.isFinite(p.reorderQty) && p.reorderQty > 0 ? p.reorderQty : Math.max(level * 2 - qty, 1);
  const unitUsd = Number.isFinite(p.unitCostUsd) ? p.unitCostUsd : null;
  const unitInr = Number.isFinite(p.unitCostInr) ? p.unitCostInr : null;
  return {
    needsOrdering: needsOrdering(d),
    outOfStock: qty <= 0,
    quantity: qty,
    reorderLevel: level,
    reorderLevelSource: Number.isFinite(p.reorderLevel) ? 'sheet' : Number.isFinite(d.lowStockThreshold) ? 'item' : 'default',
    suggestedOrderQty: suggested,
    supplier: p.supplier || '',
    unitCostUsd: unitUsd,
    unitCostInr: unitInr,
    orderCostUsd: unitUsd === null ? null : round2(suggested * unitUsd),
    orderCostInr: unitInr === null ? null : round2(suggested * unitInr),
    leadTime: p.leadTime || '',
    arrivalIfOrderedToday: Number.isFinite(p.leadTimeWeeks) ? addDays(p.leadTimeWeeks * 7) : null,
  };
}

/** True when this stock change moved the item from above its reorder level to at/below it. */
function crossedReorderLevel(before, after) {
  return needsOrdering(after) && !(Device.STOCK_STATUSES.includes(before.status) && before.quantity <= reorderLevel(before));
}

module.exports = { reorderInfo, reorderLevel, needsOrdering, crossedReorderLevel };
