const { reorderInfo, crossedReorderLevel } = require('../utils/reorder');
const { movementContext, movementReport, kioskChoices } = require('../utils/movements');
const mongoose = require('mongoose');
const Device = require('../models/Device');
const StockLog = require('../models/StockLog');
const { broadcast } = require('../utils/wsBroadcaster');

const MAX_DELTA = 10000;
const MAX_QUANTITY = 1000000;

const clampInt = (value, fallback, min, max) => {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
};

const ACTION_LABELS = {
  take_out: 'Took out',
  restock: 'Restocked',
  set_quantity: 'Set quantity',
  status_change: 'Changed status',
};

/**
 * KPI summary shared by the kiosk, the optional employee dashboard and the MCP API.
 */
async function buildSummary() {
  const lowStockDefault = Device.defaultLowStockThreshold();
  const thresholdExpr = { $ifNull: ['$lowStockThreshold', lowStockDefault] };
  const isStockStatus = { $in: ['$status', Device.STOCK_STATUSES] };

  const [totalsAgg, byCategory, byStatus, lowStockDocs, recentActivity, last24h] = await Promise.all([
    Device.aggregate([
      {
        $group: {
          _id: null,
          deviceRecords: { $sum: 1 },
          totalUnits: { $sum: '$quantity' },
          availableUnits: { $sum: { $cond: [{ $eq: ['$status', 'available'] }, '$quantity', 0] } },
          deployedUnits: { $sum: { $cond: [{ $eq: ['$status', 'deployed'] }, '$quantity', 0] } },
          lowStockCount: {
            $sum: {
              $cond: [{ $and: [isStockStatus, { $gt: ['$quantity', 0] }, { $lte: ['$quantity', thresholdExpr] }] }, 1, 0],
            },
          },
          outOfStockCount: { $sum: { $cond: [{ $and: [isStockStatus, { $lte: ['$quantity', 0] }] }, 1, 0] } },
          categories: { $addToSet: '$category' },
        },
      },
    ]),
    Device.aggregate([
      {
        $group: {
          _id: '$category',
          records: { $sum: 1 },
          units: { $sum: '$quantity' },
          availableUnits: { $sum: { $cond: [{ $eq: ['$status', 'available'] }, '$quantity', 0] } },
        },
      },
      { $sort: { units: -1, _id: 1 } },
    ]),
    Device.aggregate([
      { $group: { _id: '$status', records: { $sum: 1 }, units: { $sum: '$quantity' } } },
      { $sort: { records: -1 } },
    ]),
    Device.find(Device.buildSearchFilter({ lowStock: true })).sort({ quantity: 1, deviceName: 1 }).limit(8),
    StockLog.find().sort({ timestamp: -1 }).limit(8),
    StockLog.countDocuments({ timestamp: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } }),
  ]);

  const week = await movementReport({ days: 7, action: 'all', limit: 1 });

  const totals = totalsAgg[0] || {
    deviceRecords: 0, totalUnits: 0, availableUnits: 0, deployedUnits: 0, lowStockCount: 0, outOfStockCount: 0, categories: [],
  };

  return {
    totals: {
      deviceRecords: totals.deviceRecords,
      totalUnits: totals.totalUnits,
      availableUnits: totals.availableUnits,
      deployedUnits: totals.deployedUnits,
      lowStockCount: totals.lowStockCount,
      outOfStockCount: totals.outOfStockCount,
      categoryCount: (totals.categories || []).length,
      movementsLast24h: last24h,
    },
    byCategory: byCategory.map((c) => ({ category: c._id || 'Uncategorized', records: c.records, units: c.units, availableUnits: c.availableUnits })),
    byStatus: byStatus.map((s) => ({ status: s._id, records: s.records, units: s.units })),
    lowStock: lowStockDocs.map((d) => d.toJSON()),
    recentActivity: recentActivity.map((l) => l.toJSON()),
    takeOutsLast7Days: {
      ...week.totals,
      topOrders: week.byOrder.filter((o) => o.unitsOut > 0 && o.reason !== 'Correction / undo').slice(0, 5).map((o) => ({ order: o.order, reason: o.reason, unitsOut: o.unitsOut, people: o.people })),
    },
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Applies one stock change atomically and records it in the audit log.
 * payload: { delta?, quantity?, status?, note? }
 * Returns { status, body } so it can be reused by several routes.
 */
async function applyStockChange(deviceId, payload, user) {
  if (!mongoose.isValidObjectId(deviceId)) return { status: 400, body: { message: 'Invalid device id' } };

  const { delta: rawDelta, quantity: rawQty, status: rawStatus } = payload || {};
  const present = (v) => v !== undefined && v !== null && v !== '';
  const hasDelta = present(rawDelta);
  const hasQty = present(rawQty);
  const hasStatus = present(rawStatus);

  if (!hasDelta && !hasQty && !hasStatus) {
    return { status: 400, body: { message: 'Provide delta, quantity or status' } };
  }
  if (hasDelta && hasQty) return { status: 400, body: { message: 'Send either delta or quantity, not both' } };

  const delta = hasDelta ? Number(rawDelta) : 0;
  if (hasDelta && (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > MAX_DELTA)) {
    return { status: 400, body: { message: `delta must be a non-zero whole number between -${MAX_DELTA} and ${MAX_DELTA}` } };
  }
  const quantity = hasQty ? Number(rawQty) : null;
  if (hasQty && (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QUANTITY)) {
    return { status: 400, body: { message: `quantity must be a whole number between 0 and ${MAX_QUANTITY}` } };
  }
  const newStatus = hasStatus ? Device.normalizeStatus(rawStatus) : null;
  if (hasStatus && !newStatus) {
    return { status: 400, body: { message: `Invalid status "${rawStatus}". Use one of: ${Device.STATUSES.join(', ')}` } };
  }
  const note = typeof payload.note === 'string' ? payload.note.trim().slice(0, 500) : '';

  // Who is taking it and for which order / reason (required for take-outs, optional for returns).
  const context = movementContext({ delta, hasQty, reason: payload.reason, orderRef: payload.orderRef, personName: payload.personName, note });
  if (context.error) return { status: 400, body: { message: context.error, needsReason: true } };
  const who = context.fields;

  const filter = { _id: deviceId };
  const update = { $set: { lastUpdatedBy: user.name } };
  if (hasDelta) {
    update.$inc = { quantity: delta };
    if (delta < 0) filter.quantity = { $gte: -delta };
  }
  if (hasQty) update.$set.quantity = quantity;
  if (hasStatus) update.$set.status = newStatus;

  const before = await Device.findOneAndUpdate(filter, update, { new: false, runValidators: true });
  if (!before) {
    const current = await Device.findById(deviceId);
    if (!current) return { status: 404, body: { message: 'Device not found' } };
    return {
      status: 409,
      body: {
        message: `Not enough stock: only ${current.quantity} × ${current.deviceName} left`,
        device: current.toJSON(),
      },
    };
  }

  const previousQty = before.quantity;
  const newQty = hasDelta ? previousQty + delta : hasQty ? quantity : previousQty;
  // The count on record is now known as of today (keeps "in stock · as of" and run-out projections honest).
  if (newQty !== previousQty && before.planning && before.planning.stockAsOf) {
    await Device.updateOne({ _id: before._id }, { $set: { 'planning.stockAsOf': new Date().toISOString().slice(0, 10) } });
  }
  const after = await Device.findById(deviceId);
  const finalStatus = hasStatus ? newStatus : before.status;

  if (newQty === previousQty && finalStatus === before.status) {
    return { status: 200, body: { message: 'No change', changed: false, device: after.toJSON() } };
  }

  let action = 'status_change';
  if (hasDelta) action = delta < 0 ? 'take_out' : 'restock';
  else if (hasQty && newQty !== previousQty) action = 'set_quantity';

  const log = await StockLog.create({
    deviceId: before._id,
    deviceKey: before.deviceKey,
    unitId: before.unitId,
    hostname: before.hostname,
    deviceName: before.deviceName,
    action,
    delta: newQty - previousQty,
    previousQty,
    newQty,
    previousStatus: before.status,
    newStatus: finalStatus,
    updatedBy: user._id,
    updatedByName: user.name,
    role: user.role,
    source: 'kiosk',
    note,
    ...who,
  });

  const qtyText = newQty !== previousQty ? ` (${previousQty} → ${newQty})` : '';
  const statusText = finalStatus !== before.status ? ` [${before.status} → ${finalStatus}]` : '';
  const countText = hasDelta ? ` ${Math.abs(delta)} ×` : '';
  const purpose = who.orderRef || (who.reason && !['stock_count', 'correction'].includes(who.reason) ? who.reasonLabel : '');
  let forText = purpose ? ` ${action === 'restock' ? 'from' : 'for'} ${purpose}` : '';
  let label = action === 'restock' && purpose ? 'Returned' : ACTION_LABELS[action];
  if (who.newStock) {
    label = ACTION_LABELS[action];
    forText = ` - ${who.reasonLabel.toLowerCase()}${who.orderRef ? ` (${who.orderRef})` : ''}`;
  }
  const message = `${label}${countText} ${before.deviceName}${forText}${qtyText}${statusText}`;

  const device = after.toJSON();
  const logJson = log.toJSON();
  // Live reorder alert: this change took the item down to (or below) its reorder level.
  const reorder = crossedReorderLevel(before, after) ? reorderInfo(after) : null;
  broadcast('stock_update', { device, log: logJson, message, reorder });
  if (reorder) broadcast('reorder_alert', { device: { id: device.id, deviceName: device.deviceName, unitId: device.unitId }, reorder });

  return { status: 200, body: { message, changed: true, device, log: logJson, reorder } };
}

/** GET /api/kiosk/devices?search=&category=&status=&lowStock=true&page=1&limit=60 */
async function listDevices(req, res) {
  const limit = clampInt(req.query.limit, 60, 1, 500);
  const page = clampInt(req.query.page, 1, 1, 100000);
  const filter = Device.buildSearchFilter({
    search: req.query.search,
    category: req.query.category,
    status: req.query.status,
    location: req.query.location,
    lowStock: req.query.lowStock,
  });
  const [devices, total] = await Promise.all([
    Device.find(filter).sort({ deviceName: 1, unitId: 1 }).skip((page - 1) * limit).limit(limit),
    Device.countDocuments(filter),
  ]);
  return res.json({ devices: devices.map((d) => d.toJSON()), total, page, limit });
}

/** GET /api/kiosk/devices/:id */
async function getDevice(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid device id' });
  const device = await Device.findById(req.params.id);
  if (!device) return res.status(404).json({ message: 'Device not found' });
  const activity = await StockLog.find({ deviceId: device._id }).sort({ timestamp: -1 }).limit(10);
  return res.json({ device: device.toJSON(), activity: activity.map((l) => l.toJSON()) });
}

/** GET /api/kiosk/lookup?q=<deviceKey | unitId | hostname | text> */
async function lookupDevice(req, res) {
  const q = String(req.query.q || '').trim();
  if (!q) return res.status(400).json({ message: 'Enter a deviceKey, unitId or hostname' });
  const exact = await Device.findByIdentifier(q);
  if (exact.length) return res.json({ query: q, exact: true, devices: exact.map((d) => d.toJSON()) });
  const fuzzy = await Device.find(Device.buildSearchFilter({ search: q })).sort({ deviceName: 1 }).limit(30);
  return res.json({ query: q, exact: false, devices: fuzzy.map((d) => d.toJSON()) });
}

/** GET /api/kiosk/categories */
async function getCategories(_req, res) {
  const rows = await Device.aggregate([
    { $group: { _id: '$category', records: { $sum: 1 }, units: { $sum: '$quantity' } } },
    { $sort: { _id: 1 } },
  ]);
  return res.json({ categories: rows.map((r) => ({ category: r._id || 'Uncategorized', records: r.records, units: r.units })) });
}

/** PATCH /api/kiosk/devices/:id/stock  { delta? | quantity?, status?, note? } */
async function updateStock(req, res) {
  const result = await applyStockChange(req.params.id, req.body, req.user);
  return res.status(result.status).json(result.body);
}

/** POST /api/kiosk/stock/by-identifier  { identifier, delta? | quantity?, status?, note? } */
async function updateStockByIdentifier(req, res) {
  const identifier = String(req.body?.identifier || '').trim();
  if (!identifier) return res.status(400).json({ message: 'identifier (deviceKey, unitId or hostname) is required' });
  const matches = await Device.findByIdentifier(identifier, { limit: 20 });
  if (!matches.length) return res.status(404).json({ message: `No device found for "${identifier}"` });
  if (matches.length > 1) {
    return res.status(409).json({
      message: `"${identifier}" matches ${matches.length} records - pick one by unitId`,
      candidates: matches.map((d) => d.toJSON()),
    });
  }
  const result = await applyStockChange(matches[0]._id.toString(), req.body, req.user);
  return res.status(result.status).json(result.body);
}

/** GET /api/kiosk/activity?limit=25 */
async function getActivity(req, res) {
  const limit = clampInt(req.query.limit, 25, 1, 200);
  const logs = await StockLog.find().sort({ timestamp: -1 }).limit(limit);
  return res.json({ activity: logs.map((l) => l.toJSON()) });
}

/** GET /api/kiosk/reasons - pick lists for the take-out screen: reasons, staff names, order suggestions */
async function getReasons(_req, res) {
  return res.json(await kioskChoices());
}

/** GET /api/kiosk/movements (and /api/dashboard/movements, /api/mcp/movements) - the take-out register */
async function getMovements(req, res) {
  return res.json(
    await movementReport({
      days: req.query.days,
      action: req.query.action,
      order: req.query.order,
      reason: req.query.reason,
      person: req.query.person,
      search: req.query.search,
      limit: req.query.limit,
    })
  );
}

/** GET /api/kiosk/summary - optional KPI strip for the employee UI and kiosk */
async function getSummary(_req, res) {
  return res.json(await buildSummary());
}

module.exports = {
  listDevices,
  getDevice,
  lookupDevice,
  getCategories,
  updateStock,
  updateStockByIdentifier,
  getActivity,
  getSummary,
  getReasons,
  getMovements,
  buildSummary,
  applyStockChange,
};
