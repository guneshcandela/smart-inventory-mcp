/**
 * Turns the stock-planning data (device.planning + UpcomingOrder + DemandLine) into answers:
 * shortages, cost to cover them, what approved purchases cover, stock value, idle stock,
 * order-demand reconciliation and data-quality findings. Pure functions - no DB access.
 *
 * Stock figures use the LIVE device quantity, so kiosk take-outs/restocks after the import are reflected.
 */
const fs = require('fs');
const path = require('path');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** "Mouser Electronics, Inc" and "Mouser Electronics" -> same key. */
const supplierKey = (s) => norm(s).replace(/(inc|ltd|llc|corp|co|limited|company)+$/g, '').replace(/s$/, '');

function addDays(date, days) {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** One stock row with every derived figure the tools need. */
function planItem(device, today = new Date()) {
  const p = device.planning || {};
  const stock = Number(device.quantity) || 0;
  const requirement = Number(p.upcomingRequirement) || 0;
  const approved = Number(p.approvedQty) || 0;
  const unitUsd = Number.isFinite(p.unitCostUsd) ? p.unitCostUsd : null;
  const unitInr = Number.isFinite(p.unitCostInr) ? p.unitCostInr : null;
  const shortage = Math.max(0, requirement - stock);
  const stillShortAfterApproved = Math.max(0, requirement - stock - approved);
  return {
    name: device.deviceName,
    unitId: device.unitId,
    category: device.category,
    supplier: p.supplier || '',
    leadTime: p.leadTime || '',
    leadTimeWeeks: p.leadTimeWeeks ?? null,
    arrivalIfOrderedToday: Number.isFinite(p.leadTimeWeeks) ? addDays(today, p.leadTimeWeeks * 7) : null,
    unitCostUsd: unitUsd,
    unitCostInr: unitInr,
    stockInHand: stock,
    stockRecorded: p.stockRecorded !== false,
    upcomingRequirement: requirement,
    requirementKnown: p.requirementKnown !== false,
    remainingAfterOrders: stock - requirement,
    shortage,
    costToCoverShortageUsd: unitUsd === null ? null : round2(shortage * unitUsd),
    costToCoverShortageInr: unitInr === null ? null : round2(shortage * unitInr),
    manufacturingEstimate: Number(p.manufacturingEstimate) || 0,
    approvedQty: approved,
    approvedCostUsd: round2(p.approvedCostUsd),
    approvedCostInr: round2(p.approvedCostInr),
    stillShortAfterApproved,
    surplusAfterApproved: stock + approved - requirement,
    stockValueUsd: unitUsd === null ? null : round2(stock * unitUsd),
    stockValueInr: unitInr === null ? null : round2(stock * unitInr),
    committedValueUsd: unitUsd === null ? null : round2(Math.min(stock, requirement) * unitUsd),
    inPlanningSheet: p.inPlanningSheet !== false,
    unitCostInrEstimated: Boolean(p.inrEstimated),
    stockSource: p.stockSource || p.sourceSheet,
    stockAsOf: p.stockAsOf || null,
    countUnit: p.countUnit || 'pieces',
    stockHistory: (p.stockHistory || []).map((h) => ({ date: h.date, qty: h.qty ?? null, raw: h.raw })),
    otherNames: p.aliases || [],
    notes: p.notes || [],
    dataIssues: p.dataIssues || [],
    sourceSheet: p.sourceSheet,
    sourceRow: p.sourceRow,
  };
}

const DAY = 86400000;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/**
 * Stock movement between counts: usage rate, projected run-out vs lead time, out-of-stock items,
 * restocks and items that were not recounted in the latest count.
 */
function trends(items, today = new Date()) {
  const allDates = items.flatMap((i) => i.stockHistory.filter((h) => h.qty !== null).map((h) => h.date));
  const latestCountDate = allDates.length ? allDates.sort().at(-1) : null;
  const countDates = Array.from(new Set(allDates)).sort();

  const rows = items
    .map((i) => {
      const counted = i.stockHistory.filter((h) => h.qty !== null);
      if (counted.length < 2) return { ...i, counted };
      const first = counted[0];
      const last = counted[counted.length - 1];
      const prev = counted[counted.length - 2];
      const days = Math.max(1, daysBetween(first.date, last.date));
      const netChange = last.qty - first.qty;
      const perMonth = round2((netChange / days) * 30.44);
      const t = { ...i, counted, first, last, prev, netChange, lastChange: last.qty - prev.qty, perMonth };
      if (perMonth < 0 && i.stockInHand > 0) {
        const monthsLeft = round2(i.stockInHand / -perMonth);
        const from = i.stockAsOf || last.date;
        t.monthsLeft = monthsLeft;
        t.projectedRunOut = new Date(Date.parse(from) + monthsLeft * 30.44 * DAY).toISOString().slice(0, 10);
        const leadMonths = Number.isFinite(i.leadTimeWeeks) ? i.leadTimeWeeks / 4.35 : 1;
        t.reorderNow = t.projectedRunOut <= new Date(today.getTime() + (leadMonths + 0.5) * 30.44 * DAY).toISOString().slice(0, 10);
      }
      return t;
    });

  const view = (t) => ({
    name: t.name,
    unitId: t.unitId,
    category: t.category,
    stockInHand: t.stockInHand,
    stockAsOf: t.stockAsOf,
    counts: t.counted.map((h) => `${h.date}: ${h.qty}`).join(', '),
    netChange: t.netChange,
    lastChange: t.lastChange,
    perMonth: t.perMonth,
    valueChangeUsd: t.unitCostUsd !== null && t.netChange !== undefined ? round2(t.netChange * t.unitCostUsd) : null,
    monthsLeft: t.monthsLeft ?? null,
    projectedRunOut: t.projectedRunOut ?? null,
    leadTime: t.leadTime,
    reorderNow: Boolean(t.reorderNow),
    upcomingRequirement: t.upcomingRequirement,
  });

  const withTrend = rows.filter((t) => t.netChange !== undefined);
  const consumed = withTrend.filter((t) => t.netChange < 0);
  const staleCutoff = latestCountDate ? new Date(Date.parse(latestCountDate) - 30 * DAY).toISOString().slice(0, 10) : null;
  const stale = rows.filter((t) => t.counted.length && staleCutoff && t.counted.at(-1).date < staleCutoff);
  const staleByDate = {};
  stale.forEach((t) => {
    const d = t.counted.at(-1).date;
    staleByDate[d] = (staleByDate[d] || 0) + 1;
  });
  const zero = rows.filter((t) => t.stockRecorded && t.stockInHand === 0);

  return {
    countDates,
    latestCountDate,
    totals: {
      itemsWithHistory: withTrend.length,
      itemsDecreasing: consumed.length,
      itemsIncreasing: withTrend.filter((t) => t.netChange > 0).length,
      itemsUnchanged: withTrend.filter((t) => t.netChange === 0).length,
      unitsUsedNet: -sum(consumed, 'netChange'),
      valueUsedNetUsd: round2(-consumed.reduce((a, t) => a + (t.unitCostUsd !== null ? t.netChange * t.unitCostUsd : 0), 0)),
      reorderNow: rows.filter((t) => t.reorderNow).length,
      outOfStock: zero.length,
      notRecountedInLast30Days: stale.length,
      neverCounted: items.filter((i) => !i.stockRecorded).length,
    },
    reorderNow: rows.filter((t) => t.reorderNow).sort((a, b) => a.projectedRunOut.localeCompare(b.projectedRunOut)).map(view),
    fastestFalling: [...consumed].sort((a, b) => a.perMonth - b.perMonth).slice(0, 10).map(view),
    biggestValueDrop: consumed
      .filter((t) => t.unitCostUsd !== null)
      .sort((a, b) => a.netChange * a.unitCostUsd - b.netChange * b.unitCostUsd)
      .slice(0, 10)
      .map(view),
    restocked: withTrend.filter((t) => t.lastChange > 0).sort((a, b) => b.lastChange - a.lastChange).slice(0, 10).map(view),
    outOfStock: zero.map((t) => ({
      name: t.name,
      unitId: t.unitId,
      category: t.category,
      zeroSince: (() => {
        let since = null;
        for (let k = t.counted.length - 1; k >= 0 && t.counted[k].qty === 0; k -= 1) since = t.counted[k].date;
        return since || t.stockAsOf;
      })(),
      upcomingRequirement: t.upcomingRequirement,
      leadTime: t.leadTime,
    })),
    notRecounted: { cutoff: staleCutoff, byLastCountDate: staleByDate, examples: stale.slice(0, 10).map((t) => ({ name: t.name, lastCounted: t.counted.at(-1).date, qty: t.stockInHand })) },
  };
}

const sum = (items, field) => round2(items.reduce((a, i) => a + (Number(i[field]) || 0), 0));

function procurement(items) {
  const shortages = items.filter((i) => i.shortage > 0).sort((a, b) => (b.costToCoverShortageUsd || 0) - (a.costToCoverShortageUsd || 0));
  const approved = items
    .filter((i) => i.approvedQty > 0)
    .map((i) => ({
      ...i,
      neededToCoverShortage: Math.min(i.shortage, i.approvedQty),
      beyondCurrentNeed: Math.max(0, i.approvedQty - i.shortage),
    }))
    .sort((a, b) => b.approvedCostUsd - a.approvedCostUsd);
  return {
    totals: {
      itemsTracked: items.length,
      itemsWithRequirementData: items.filter((i) => i.requirementKnown).length,
      itemsShort: shortages.length,
      unitsShort: sum(shortages, 'shortage'),
      costToCoverShortagesUsd: sum(shortages, 'costToCoverShortageUsd'),
      costToCoverShortagesInr: sum(shortages, 'costToCoverShortageInr'),
      itemsStillShortAfterApprovedPurchases: items.filter((i) => i.stillShortAfterApproved > 0).length,
      approvedPurchaseLines: approved.length,
      approvedSpendUsd: sum(approved, 'approvedCostUsd'),
      approvedSpendInr: sum(approved, 'approvedCostInr'),
      approvedSpendBeyondCurrentNeedUsd: round2(approved.reduce((a, i) => a + i.beyondCurrentNeed * (i.unitCostUsd || 0), 0)),
    },
    shortages,
    stillShortAfterApprovedPurchases: items.filter((i) => i.stillShortAfterApproved > 0),
    fullyCommitted: items.filter((i) => i.upcomingRequirement > 0 && i.remainingAfterOrders === 0),
    approvedPurchases: approved,
    stockNotRecorded: items.filter((i) => !i.stockRecorded),
  };
}

/** Most common spelling per supplier key, used as the display name. */
function supplierLabels(items) {
  const counts = new Map();
  items.forEach((i) => {
    if (!i.supplier) return;
    const k = supplierKey(i.supplier);
    if (!counts.has(k)) counts.set(k, new Map());
    const m = counts.get(k);
    m.set(i.supplier, (m.get(i.supplier) || 0) + 1);
  });
  const labels = new Map();
  const variants = [];
  counts.forEach((m, k) => {
    const sorted = Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
    labels.set(k, sorted[0][0]);
    if (sorted.length > 1) variants.push({ supplier: sorted[0][0], spellings: sorted.map(([s]) => s) });
  });
  return { labels, variants };
}

function stockValue(items, groupBy = 'category') {
  const { labels } = supplierLabels(items);
  const keyOf = (i) => (groupBy === 'supplier' ? labels.get(supplierKey(i.supplier)) || '(no supplier)' : i.category);
  const groups = new Map();
  items.forEach((i) => {
    const k = keyOf(i);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  });
  const rows = Array.from(groups.entries())
    .map(([key, list]) => ({
      [groupBy]: key,
      items: list.length,
      units: sum(list, 'stockInHand'),
      stockValueUsd: sum(list, 'stockValueUsd'),
      stockValueInr: sum(list, 'stockValueInr'),
      committedValueUsd: sum(list, 'committedValueUsd'),
      approvedSpendUsd: sum(list, 'approvedCostUsd'),
      itemsShort: list.filter((i) => i.shortage > 0).length,
    }))
    .sort((a, b) => b.stockValueUsd - a.stockValueUsd);
  const pick = (i) => ({
    name: i.name, unitId: i.unitId, category: i.category, supplier: i.supplier, stockInHand: i.stockInHand,
    unitCostUsd: i.unitCostUsd, stockValueUsd: i.stockValueUsd, stockValueInr: i.stockValueInr, upcomingRequirement: i.upcomingRequirement,
  });
  const totalValue = sum(items, 'stockValueUsd');
  const committed = sum(items, 'committedValueUsd');
  const idle = items.filter((i) => i.upcomingRequirement === 0 && i.stockInHand > 0);
  return {
    groupBy,
    totals: {
      items: items.length,
      units: sum(items, 'stockInHand'),
      stockValueUsd: totalValue,
      stockValueInr: sum(items, 'stockValueInr'),
      committedToUpcomingOrdersUsd: committed,
      notCommittedUsd: round2(totalValue - committed),
      idleItems: idle.length,
      idleStockValueUsd: sum(idle, 'stockValueUsd'),
      itemsWithoutCost: items.filter((i) => i.unitCostUsd === null).length,
      itemsWithRequirementData: items.filter((i) => i.requirementKnown).length,
      itemsWithEstimatedInr: items.filter((i) => i.unitCostInrEstimated).length,
    },
    groups: rows,
    topValueItems: [...items].sort((a, b) => (b.stockValueUsd || 0) - (a.stockValueUsd || 0)).slice(0, 10).map(pick),
    idleStock: idle.sort((a, b) => (b.stockValueUsd || 0) - (a.stockValueUsd || 0)).slice(0, 10).map(pick),
  };
}

let demandMapCache = null;
function demandItemMap() {
  if (!demandMapCache) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'demandItemMap.json'), 'utf8'));
      delete raw._comment;
      demandMapCache = raw;
    } catch {
      demandMapCache = {};
    }
  }
  return demandMapCache;
}

/** Compares the order roll-up (what customers need) with the stock table's "Estimated requirement" column. */
function reconcileDemand(demandLines, items) {
  const map = demandItemMap();
  return demandLines.map((line) => {
    let matched = [];
    if (Object.prototype.hasOwnProperty.call(map, line.item)) {
      const pattern = map[line.item];
      matched = pattern ? items.filter((i) => new RegExp(pattern, 'i').test(i.name)) : [];
    } else {
      const words = String(line.item).toLowerCase().split(/\s+/).filter(Boolean);
      const hits = items.filter((i) => words.every((w) => i.name.toLowerCase().includes(w)));
      if (hits.length === 1) matched = hits;
    }
    const stock = sum(matched, 'stockInHand');
    const sheetRequirement = sum(matched, 'upcomingRequirement');
    const parts = String(line.breakdown).split('+').map((p) => Number(p.trim())).filter(Number.isFinite);
    const breakdownSum = parts.reduce((a, b) => a + b, 0);
    const priced = matched.find((i) => i.unitCostUsd !== null);
    const shortVsOrders = matched.length ? Math.max(0, line.totalQty - stock) : null;
    let verdict;
    if (!matched.length) verdict = 'no matching stock row - demand is not tracked in the stock table';
    else if (line.totalQty > sheetRequirement) verdict = `stock table under-counts demand by ${line.totalQty - sheetRequirement}`;
    else if (line.totalQty < sheetRequirement) verdict = `stock table requirement is ${sheetRequirement - line.totalQty} higher than the orders add up to`;
    else verdict = 'consistent';
    return {
      item: line.item,
      breakdown: line.breakdown,
      orderDemand: line.totalQty,
      breakdownAddsUpTo: breakdownSum,
      matchedStockRows: matched.map((i) => ({ name: i.name, unitId: i.unitId, stockInHand: i.stockInHand, upcomingRequirement: i.upcomingRequirement })),
      stockInHand: stock,
      stockTableRequirement: sheetRequirement,
      shortageAgainstOrderDemand: shortVsOrders,
      costToCoverOrderShortageUsd: shortVsOrders && priced ? round2(shortVsOrders * priced.unitCostUsd) : null,
      costToCoverOrderShortageInr: shortVsOrders && priced && priced.unitCostInr !== null ? round2(shortVsOrders * priced.unitCostInr) : null,
      verdict,
    };
  });
}

function dataIssues(items, reconciliation) {
  const { variants } = supplierLabels(items);
  return {
    rowIssues: items.filter((i) => i.dataIssues.length).map((i) => ({ name: i.name, unitId: i.unitId, sourceSheet: i.sourceSheet, sourceRow: i.sourceRow, issues: i.dataIssues })),
    demandMismatches: reconciliation.filter((r) => r.verdict !== 'consistent' || r.breakdownAddsUpTo !== r.orderDemand),
    supplierSpellingVariants: variants,
    itemsWithoutCost: items.filter((i) => i.unitCostUsd === null).map((i) => ({ name: i.name, unitId: i.unitId })),
  };
}

module.exports = { planItem, procurement, stockValue, reconcileDemand, dataIssues, trends, supplierKey, round2 };
