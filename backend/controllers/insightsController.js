const Device = require('../models/Device');
const { UpcomingOrder, DemandLine } = require('../models/PlanningRecord');
const { planItem, procurement, stockValue, reconcileDemand, dataIssues, trends } = require('../utils/planningAnalysis');

/**
 * READ-ONLY analysis endpoints over the stock-planning data (GET /api/mcp/insights/*).
 * They answer questions instead of returning raw rows: shortages, costs, coverage, value, data quality.
 */

async function loadItems({ search, category } = {}) {
  const filter = { planning: { $exists: true } };
  const byCategory = Device.buildSearchFilter({ category });
  const base = Object.keys(byCategory).length ? { $and: [filter, byCategory] } : filter;
  let devices;
  if (search && String(search).trim()) {
    // Same natural-language matching as stock lookups (case/separator-insensitive, then fuzzy).
    devices = (await Device.smartSearch(search, { baseFilter: base, limit: 500, lean: true })).devices;
  } else {
    devices = await Device.find(base).sort({ category: 1, deviceName: 1 }).lean();
  }
  const today = new Date();
  return devices.map((d) => planItem(d, today));
}

const noData = (res) =>
  res.json({
    empty: true,
    message:
      'No inventory workbook has been imported with planning data yet. Upload the .xlsx with Sync Excel (admin) or run: npm run import:stock -- "<file.xlsx>" in backend/',
  });

/** GET /api/mcp/insights/procurement?search=&category= */
async function getProcurement(req, res) {
  const filtered = Boolean(req.query.search || req.query.category);
  const [items, allItems, demand] = await Promise.all([
    loadItems({ search: req.query.search, category: req.query.category }),
    filtered ? loadItems() : null,
    DemandLine.find({}).lean(),
  ]);
  if (!items.length) return filtered ? res.json({ matched: 0, ...procurement([]), orderDemandGaps: [] }) : noData(res);
  // Where customer orders need more than the stock table plans for, the sheet's "requirement" hides a real shortage.
  const inScope = new Set(items.map((i) => i.unitId));
  const orderDemandGaps = reconcileDemand(demand, allItems || items).filter(
    (r) =>
      r.shortageAgainstOrderDemand > 0 &&
      r.orderDemand > r.stockTableRequirement &&
      r.matchedStockRows.some((m) => inScope.has(m.unitId))
  );
  return res.json({
    asOf: new Date().toISOString().slice(0, 10),
    filters: { search: req.query.search || null, category: req.query.category || null },
    ...procurement(items),
    orderDemandGaps,
  });
}

/** GET /api/mcp/insights/stock-value?groupBy=category|supplier&category= */
async function getStockValue(req, res) {
  const groupBy = req.query.groupBy === 'supplier' ? 'supplier' : 'category';
  const items = await loadItems({ category: req.query.category });
  if (!items.length) return req.query.category ? res.json({ matched: 0, groupBy }) : noData(res);
  return res.json(stockValue(items, groupBy));
}

/** GET /api/mcp/insights/orders?customer= */
async function getOrders(req, res) {
  const [items, orders, demand] = await Promise.all([
    loadItems(),
    UpcomingOrder.find({}).sort({ sourceSheet: 1, sourceRow: 1 }).lean(),
    DemandLine.find({}).sort({ sourceSheet: 1, sourceRow: 1 }).lean(),
  ]);
  if (!items.length && !orders.length) return noData(res);
  const customer = String(req.query.customer || '').trim().toLowerCase();
  const strip = ({ _id, __v, importedAt, ...rest }) => rest;
  const filteredOrders = (customer ? orders.filter((o) => `${o.customer} ${o.owner}`.toLowerCase().includes(customer)) : orders).map(strip);
  const reconciliation = reconcileDemand(demand, items);
  return res.json({
    orders: filteredOrders,
    demand: reconciliation,
    totals: {
      orders: filteredOrders.length,
      demandLines: reconciliation.length,
      linesShortAgainstOrderDemand: reconciliation.filter((r) => r.shortageAgainstOrderDemand > 0).length,
      linesWhereStockTableUnderCounts: reconciliation.filter((r) => r.verdict.startsWith('stock table under-counts')).length,
      linesWithoutStockRow: reconciliation.filter((r) => !r.matchedStockRows.length).length,
    },
  });
}

/** GET /api/mcp/insights/data-issues */
async function getDataIssues(_req, res) {
  const [items, demand] = await Promise.all([loadItems(), DemandLine.find({}).lean()]);
  if (!items.length) return noData(res);
  const out = dataIssues(items, reconcileDemand(demand, items));
  return res.json({
    counts: {
      rowsWithIssues: out.rowIssues.length,
      demandMismatches: out.demandMismatches.length,
      supplierSpellingVariants: out.supplierSpellingVariants.length,
      itemsWithoutCost: out.itemsWithoutCost.length,
    },
    ...out,
  });
}

/** GET /api/mcp/insights/trends?search=&category= */
async function getTrends(req, res) {
  const filtered = Boolean(req.query.search || req.query.category);
  const items = await loadItems({ search: req.query.search, category: req.query.category });
  if (!items.length) return filtered ? res.json({ matched: 0 }) : noData(res);
  return res.json({ asOf: new Date().toISOString().slice(0, 10), filters: { search: req.query.search || null, category: req.query.category || null }, ...trends(items) });
}

module.exports = { getProcurement, getStockValue, getOrders, getDataIssues, getTrends };
