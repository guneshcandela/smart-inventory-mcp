const Device = require('../models/Device');
const StockLog = require('../models/StockLog');
const { buildSummary } = require('./kioskController');
const { planItem } = require('../utils/planningAnalysis');
const { reorderInfo } = require('../utils/reorder');

/**
 * READ-ONLY REST endpoints consumed by the FastMCP server (mcp-server/server.py).
 * Every route here is GET-only and protected by the x-mcp-token guard.
 * Nothing in this controller writes to MongoDB.
 */

const clampInt = (value, fallback, min, max) => {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
};

/** Planning figures (supplier, cost, requirement, shortage...) for devices imported from the stock-planning sheet. */
function planningView(d) {
  const { name, unitId, category, stockInHand, ...rest } = planItem(d);
  return rest;
}

/** Compact, LLM-friendly representation of a device. */
function toPublic(device) {
  const d = typeof device.toJSON === 'function' ? device.toJSON() : device;
  return {
    id: d.id || (d._id && d._id.toString()),
    deviceKey: d.deviceKey,
    unitId: d.unitId,
    hostname: d.hostname,
    deviceName: d.deviceName,
    category: d.category,
    location: d.location,
    status: d.status,
    quantity: d.quantity,
    lowStockThreshold: d.lowStockThreshold,
    isLowStock: Boolean(d.isLowStock),
    extraFields: d.extraFields || {},
    ...(d.planning ? { planning: planningView(d) } : {}),
    lastUpdatedBy: d.lastUpdatedBy || '',
    updatedAt: d.updatedAt,
  };
}

function aggregateStock(devices) {
  const byStatus = {};
  let totalQuantity = 0;
  devices.forEach((d) => {
    totalQuantity += d.quantity;
    byStatus[d.status] = (byStatus[d.status] || 0) + d.quantity;
  });
  return { totalQuantity, availableQuantity: byStatus.available || 0, byStatus };
}

/**
 * GET /api/mcp/stock?query=<name | deviceKey | unitId | hostname>&status=
 * Exact identifier match first, then an all-words search, then a best-effort partial match.
 */
async function getStock(req, res) {
  const query = String(req.query.query || req.query.q || '').trim();
  if (!query) return res.status(400).json({ message: 'query is required (device name, deviceKey, unitId or hostname)' });
  const statusFilter = req.query.status ? Device.normalizeStatus(req.query.status) : null;

  // Exact id -> all words (case/separator-insensitive) -> fuzzy (typos, part numbers, partial word sets)
  let { devices, matchType } = await Device.smartSearch(query, { limit: 100 });
  if (matchType === 'fuzzy') matchType = 'partial';

  if (statusFilter) devices = devices.filter((d) => d.status === statusFilter);
  const list = devices.map(toPublic);

  return res.json({
    query,
    statusFilter,
    matchType: list.length ? matchType : 'none',
    matchCount: list.length,
    ...aggregateStock(list),
    devices: list,
  });
}

/**
 * GET /api/mcp/devices?search=&category=&status=&location=&lowStock=&limit=
 * GET /api/mcp/devices?unitIds=A,B,C  - exact items in the given order (the detail cards under a Claude answer),
 *                                        each with its reorder suggestion.
 */
async function searchDevices(req, res) {
  const limit = clampInt(req.query.limit, 25, 1, 200);
  if (req.query.unitIds) {
    const ids = String(req.query.unitIds).split(',').map((s) => s.trim()).filter(Boolean).slice(0, limit);
    const docs = await Device.find({
      $or: [{ unitId: { $in: ids } }, ...ids.filter((i) => /^[a-f0-9]{24}$/i.test(i)).map((i) => ({ _id: i }))],
    });
    const rank = new Map(ids.map((id, i) => [id.toLowerCase(), i]));
    const pos = (d) => rank.get(String(d.unitId).toLowerCase()) ?? rank.get(String(d._id)) ?? ids.length;
    const list = docs.sort((a, b) => pos(a) - pos(b)).map((d) => ({ ...toPublic(d), reorder: reorderInfo(d) }));
    return res.json({ unitIds: ids, total: list.length, count: list.length, ...aggregateStock(list), devices: list });
  }
  const filters = {
    search: req.query.search || '',
    category: req.query.category || '',
    status: req.query.status || '',
    location: req.query.location || '',
    lowStock: req.query.lowStock === 'true' || req.query.lowStock === '1',
  };
  const filter = Device.buildSearchFilter(filters);
  const [devices, total] = await Promise.all([
    Device.find(filter).sort({ category: 1, deviceName: 1 }).limit(limit),
    Device.countDocuments(filter),
  ]);
  const list = devices.map(toPublic);
  return res.json({ filters, total, count: list.length, ...aggregateStock(list), devices: list });
}

/** GET /api/mcp/devices/:identifier - full details + recent activity */
async function getDeviceDetails(req, res) {
  const identifier = String(req.params.identifier || '').trim();
  const { devices, matchType } = await Device.smartSearch(identifier, { limit: 20 });
  if (!devices.length) return res.status(404).json({ message: `No device found for "${identifier}"`, identifier, matchCount: 0, devices: [] });

  const activity = await StockLog.find({ deviceId: { $in: devices.map((d) => d._id) } }).sort({ timestamp: -1 }).limit(10);
  const list = devices.map(toPublic);
  return res.json({
    identifier,
    matchType,
    matchCount: list.length,
    device: list[0],
    devices: list,
    recentActivity: activity.map((l) => {
      const j = l.toJSON();
      return {
        deviceName: j.deviceName,
        unitId: j.unitId,
        action: j.action,
        delta: j.delta,
        previousQty: j.previousQty,
        newQty: j.newQty,
        previousStatus: j.previousStatus,
        newStatus: j.newStatus,
        updatedByName: j.updatedByName,
        role: j.role,
        source: j.source,
        timestamp: j.timestamp,
      };
    }),
  });
}

/** GET /api/mcp/low-stock?threshold=  (default: each device's own lowStockThreshold) */
async function getLowStock(req, res) {
  const hasThreshold = req.query.threshold !== undefined && req.query.threshold !== '';
  let filter;
  if (hasThreshold) {
    const threshold = clampInt(req.query.threshold, 5, 0, 1000000);
    filter = { status: { $in: Device.STOCK_STATUSES }, quantity: { $lte: threshold } };
  } else {
    filter = Device.buildSearchFilter({ lowStock: true });
  }
  const devices = await Device.find(filter).sort({ quantity: 1, deviceName: 1 }).limit(200);
  // Reorder list: what to order, from whom, how much it costs and when it would arrive.
  const list = devices.map((d) => ({ ...toPublic(d), reorder: reorderInfo(d) }));
  const sum = (field) => Math.round(list.reduce((a, d) => a + (d.reorder[field] || 0), 0) * 100) / 100;
  return res.json({
    threshold: hasThreshold ? Number(req.query.threshold) : 'per-item reorder level',
    defaultReorderLevel: Device.defaultLowStockThreshold(),
    itemsWithOwnReorderLevel: await Device.countDocuments({ 'planning.reorderLevel': { $exists: true } }),
    count: list.length,
    outOfStockCount: list.filter((d) => d.quantity <= 0).length,
    estimatedOrderCostUsd: sum('orderCostUsd'),
    estimatedOrderCostInr: sum('orderCostInr'),
    itemsWithoutPrice: list.filter((d) => d.reorder.orderCostUsd === null).length,
    devices: list,
  });
}

/** GET /api/mcp/summary */
async function getSummary(_req, res) {
  const summary = await buildSummary();
  return res.json({
    ...summary,
    lowStock: summary.lowStock.map(toPublic),
  });
}

/**
 * GET /api/mcp/catalog - every item's name, category, unitId and other names, without quantities.
 * Stable between imports, so the MCP server can put it in Claude's (cached) system prompt and Claude can map
 * user wording ("ax-200", "green chassis", "BE200NGWG") to exact item names before calling tools.
 */
async function getCatalog(_req, res) {
  const devices = await Device.find({}).select('deviceName category unitId planning.aliases').sort({ category: 1, deviceName: 1 }).lean();
  const byCategory = {};
  devices.forEach((d) => {
    const cat = d.category || 'Uncategorized';
    (byCategory[cat] = byCategory[cat] || []).push({
      name: d.deviceName,
      unitId: d.unitId,
      ...(d.planning && d.planning.aliases && d.planning.aliases.length ? { otherNames: d.planning.aliases } : {}),
    });
  });
  return res.json({ itemCount: devices.length, categories: Object.keys(byCategory).length, byCategory });
}

module.exports = { getStock, searchDevices, getDeviceDetails, getLowStock, getSummary, getCatalog, toPublic };
