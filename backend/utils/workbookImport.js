/**
 * Imports the inventory workbook (or a single CSV) into MongoDB. Used by the CLI and by the admin upload.
 *
 *   npm run import:stock -- "<file.xlsx|.csv>" [--dry-run] [--stock-sheet "Sheet1"] [--planning-sheet "Sep 2026"]
 *
 * Sheet roles (detected from the header row, not the sheet name):
 *   - stock sheet     : Name + 2 or more count-date columns ("11-May.2026", "8-Sep-26")  -> stock of record + history
 *   - planning sheet  : Name + "Stock in Hand" (+ cost, requirement, approvals, upcoming orders)
 * When a workbook has several planning sheets (monthly copies), the one whose NAME is the latest date wins
 * ("Sep 2026" beats "30-5-26"); undated ones ("Sheet2") are skipped. Override with --planning-sheet.
 *
 * Items of the two sheets are linked by name (config/sheetItemMap.json for names that differ). The quantity comes
 * from the stock sheet's latest count; planning figures come from the planning sheet. Disagreements are reported.
 */
const fs = require('fs');
const path = require('path');

const { readSheetsFromBuffer, parsePlanningSheet, writeSheet, parseLeadWeeks } = require('./importStockSheet');
const { parseStockSheet, parseDateLabel } = require('./stockHistorySheet');

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const text = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const slug = (s) => text(s).toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');

function loadItemMap() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'sheetItemMap.json'), 'utf8'));
    delete raw._comment;
    return raw;
  } catch {
    return {};
  }
}

/** Sorts every sheet into stock / planning / other and picks the ones to use. */
function chooseSheets(sheets, { stockSheet, planningSheet } = {}) {
  const stock = [];
  const planning = [];
  const skipped = [];
  sheets.forEach(({ name, rows }) => {
    const p = parsePlanningSheet(rows, name);
    if (p) return planning.push({ ...p, nameDate: parseDateLabel(name) });
    const s = parseStockSheet(rows, name);
    if (s) return stock.push(s);
    return skipped.push({ sheet: name, reason: 'not an inventory layout (no Name + Stock in Hand / count-date header)' });
  });

  const pick = (list, wanted, kind) => {
    if (!list.length) return null;
    if (wanted) {
      const hit = list.find((x) => x.sheetName === wanted || x.sheetName.trim() === wanted.trim());
      if (!hit) throw new Error(`${kind} sheet "${wanted}" not found or has a different layout. ${kind} sheets: ${list.map((x) => x.sheetName).join(', ') || 'none'}`);
      return hit;
    }
    if (list.length === 1) return list[0];
    if (kind === 'Planning') {
      const dated = list.filter((x) => x.nameDate).sort((a, b) => b.nameDate.localeCompare(a.nameDate));
      return dated[0] || list[0];
    }
    return list[0];
  };

  const chosenStock = pick(stock, stockSheet, 'Stock');
  const chosenPlanning = pick(planning, planningSheet, 'Planning');
  stock.filter((s) => s !== chosenStock).forEach((s) => skipped.push({ sheet: s.sheetName, reason: `another stock-count sheet; using "${chosenStock.sheetName}"` }));
  planning
    .filter((p) => p !== chosenPlanning)
    .forEach((p) => skipped.push({
      sheet: p.sheetName,
      reason: p.nameDate
        ? `older planning sheet (${p.nameDate}); using "${chosenPlanning.sheetName}"`
        : `planning sheet without a date in its name; using "${chosenPlanning.sheetName}" (pick it with --planning-sheet)`,
    }));
  return { stock: chosenStock, planning: chosenPlanning, skipped };
}

function merge(stock, planning) {
  const items = [];
  const sheetIssues = [...((planning && planning.sheetIssues) || [])];
  const planningDate = planning ? planning.nameDate : null;
  const itemMap = loadItemMap();

  // Exchange rate implied by the planning sheet (median INR/USD), used for items that only have a USD cost.
  const rates = ((planning && planning.items) || [])
    .map((i) => i.planning.unitCostInr / i.planning.unitCostUsd)
    .filter((r) => Number.isFinite(r) && r > 0)
    .sort((a, b) => a - b);
  const inrRate = rates.length ? rates[Math.floor(rates.length / 2)] : null;

  const stockByKey = new Map();
  const stockByName = new Map();
  ((stock && stock.items) || []).forEach((s) => {
    stockByKey.set(`${s.category}|${s.name}`, s);
    const k = norm(s.name);
    if (!stockByName.has(k)) stockByName.set(k, []);
    stockByName.get(k).push(s);
  });
  const linked = new Set();

  // 1) Planning items, with their stock-sheet row when there is one.
  ((planning && planning.items) || []).forEach((p) => {
    let s = null;
    if (stock) {
      if (Object.prototype.hasOwnProperty.call(itemMap, p.name)) {
        const key = itemMap[p.name];
        s = key ? stockByKey.get(key) || null : null;
        if (key && !s) sheetIssues.push(`sheetItemMap.json: "${key}" (for "${p.name}") is not in ${stock.sheetName}`);
      } else {
        const candidates = stockByName.get(norm(p.name)) || [];
        s = candidates.find((c) => norm(c.category) === norm(p.category)) || candidates[0] || null;
      }
      if (s && linked.has(s)) {
        sheetIssues.push(`"${s.name}" in ${stock.sheetName} is linked to more than one planning item`);
      }
    }
    const pl = p.planning;
    const issues = [...pl.dataIssues];
    const stockIssueIdx = issues.findIndex((m) => m.startsWith('Stock in Hand is'));
    let quantity = p.quantity;
    let stockRecorded = pl.stockRecorded;
    let stockSource = planning.sheetName;
    let stockAsOf = planningDate;

    if (s) {
      linked.add(s);
      issues.push(...s.issues);
      if (s.latest && pl.stockRecorded && planningDate && s.latest.date < planningDate) {
        // The planning sheet is newer than the item's last count in the stock sheet.
        if (s.latest.qty !== p.quantity) {
          issues.push(`${stock.sheetName} last counted it on ${s.latest.date} (${s.latest.qty}), before the ${planning.sheetName} sheet - using ${planning.sheetName} value ${p.quantity}`);
        }
      } else if (s.latest) {
        if (pl.stockRecorded && s.latest.qty !== p.quantity) {
          issues.push(`${stock.sheetName} count (${s.latest.date}) is ${s.latest.qty} but ${planning.sheetName} "Stock in Hand" is ${p.quantity} - using ${stock.sheetName}`);
        }
        if (stockIssueIdx >= 0) issues[stockIssueIdx] += ` - using ${stock.sheetName} count ${s.latest.qty} (${s.latest.date})`;
        quantity = s.latest.qty;
        stockRecorded = true;
        stockSource = stock.sheetName;
        stockAsOf = s.latest.date;
      } else if (stockIssueIdx >= 0) issues[stockIssueIdx] += ' - treated as 0';
      if (Number.isFinite(s.unitCostUsd) && Number.isFinite(pl.unitCostUsd) && Math.abs(s.unitCostUsd - pl.unitCostUsd) > Math.max(0.01, pl.unitCostUsd * 0.01)) {
        issues.push(`Unit cost differs: ${stock.sheetName} $${s.unitCostUsd} vs ${planning.sheetName} $${pl.unitCostUsd} - using ${planning.sheetName}`);
      }
    } else {
      if (stockIssueIdx >= 0) issues[stockIssueIdx] += ' - treated as 0';
      if (stock) issues.push(`No row in ${stock.sheetName} - stock taken from ${planning.sheetName}`);
    }

    items.push({
      ...p,
      quantity,
      planning: {
        ...pl,
        unitCostUsd: pl.unitCostUsd ?? (s && Number.isFinite(s.unitCostUsd) ? s.unitCostUsd : undefined),
        stockRecorded,
        stockSource,
        stockAsOf,
        planningSheetStock: pl.stockRecorded ? p.quantity : undefined,
        stockHistory: s ? s.history : [],
        countUnit: s ? s.countUnit : 'pieces',
        aliases: s && norm(s.name) !== norm(p.name) ? [s.name] : [],
        notes: s ? s.notes : [],
        stockSheetRow: s ? s.sheetRow : undefined,
        inPlanningSheet: true,
        inrEstimated: false,
        dataIssues: issues,
      },
    });
  });

  // 2) Stock-sheet items that are not in the planning sheet.
  const usedIds = new Set(items.map((i) => i.unitId));
  const firstByName = new Map();
  linked.forEach((s) => firstByName.set(norm(s.name), s));
  ((stock && stock.items) || []).forEach((s) => {
    if (linked.has(s)) return;
    const prev = firstByName.get(norm(s.name));
    if (prev && norm(prev.category) !== norm(s.category)) {
      const cost = (x) => (Number.isFinite(x.unitCostUsd) ? ` at $${x.unitCostUsd}` : '');
      sheetIssues.push(
        `"${s.name}" is listed under both ${prev.category} (row ${prev.sheetRow}${cost(prev)}) and ${s.category} (row ${s.sheetRow}${cost(s)}) - imported once`
      );
      return;
    }
    const issues = [...s.issues];
    if (prev) issues.push(`Same name as row ${prev.sheetRow} (${prev.latest ? prev.latest.qty : 'no count'}) - kept as a separate item`);
    if (!s.latest) issues.push('Never counted - no stock figure in any count column');
    if (!prev) firstByName.set(norm(s.name), s);

    let unitId = `INV-${slug(s.category)}-${slug(s.name)}`.slice(0, 116);
    if (usedIds.has(unitId)) unitId = `${unitId}-${slug(s.serialNo || String(s.sheetRow))}`;
    usedIds.add(unitId);
    const costInr = Number.isFinite(s.unitCostUsd) && inrRate ? Math.round(s.unitCostUsd * inrRate * 100) / 100 : undefined;

    items.push({
      sheetRow: s.sheetRow,
      category: s.category,
      name: s.name,
      unitId,
      deviceKey: `DEV-${slug(s.name)}`.slice(0, 120),
      quantity: s.latest ? s.latest.qty : 0,
      planning: {
        sourceSheet: stock.sheetName,
        sourceRow: s.sheetRow,
        serialNo: s.serialNo,
        supplier: s.supplier,
        leadTime: s.leadTime,
        leadTimeWeeks: parseLeadWeeks(s.leadTime) ?? undefined,
        unitCostUsd: Number.isFinite(s.unitCostUsd) ? s.unitCostUsd : undefined,
        unitCostInr: costInr,
        inrEstimated: costInr !== undefined,
        upcomingRequirement: 0,
        requirementKnown: false,
        manufacturingEstimate: 0,
        approvedQty: 0,
        approvedCostUsd: 0,
        approvedCostInr: 0,
        stockRecorded: Boolean(s.latest),
        sheetRemaining: '',
        stockSource: stock.sheetName,
        stockAsOf: s.latest ? s.latest.date : undefined,
        stockHistory: s.history,
        countUnit: s.countUnit,
        aliases: [],
        notes: s.notes,
        stockSheetRow: s.sheetRow,
        inPlanningSheet: false,
        dataIssues: issues,
      },
    });
  });

  return {
    sheetName: planning ? planning.sheetName : stock.sheetName,
    hasPlanning: Boolean(planning),
    items,
    orders: planning ? planning.orders : [],
    demand: planning ? planning.demand : [],
    sheetIssues,
    inrRate,
    stats: {
      linked: linked.size,
      planningOnly: planning ? planning.items.length - linked.size : 0,
      stockOnly: items.filter((i) => !i.planning.inPlanningSheet).length,
    },
  };
}

/** buffer + file name -> { merged, stock, planning, skipped } (nothing written). */
function parseWorkbook(buffer, fileName, options = {}) {
  const sheets = readSheetsFromBuffer(buffer, fileName);
  const { stock, planning, skipped } = chooseSheets(sheets, options);
  if (!stock && !planning) return { merged: null, stock, planning, skipped };
  return { merged: merge(stock, planning), stock, planning, skipped };
}

function describe({ merged, stock, planning, skipped }) {
  const lines = [];
  if (stock) lines.push(`Stock sheet   : "${stock.sheetName}" - ${stock.items.length} items, counts on ${stock.countDates.join(', ')}`);
  if (planning) lines.push(`Planning sheet: "${planning.sheetName}" - ${planning.items.length} items, ${planning.orders.length} upcoming orders, ${planning.demand.length} demand lines`);
  skipped.forEach((s) => lines.push(`Skipped       : "${s.sheet}" - ${s.reason}`));
  if (merged) {
    lines.push(
      `Result        : ${merged.items.length} items (${merged.stats.linked} in both sheets, ${merged.stats.planningOnly} only in planning, ${merged.stats.stockOnly} only in stock sheet)`
    );
    if (merged.inrRate) lines.push(`INR rate      : ${merged.inrRate.toFixed(2)} per USD (from the planning sheet; used for items with only a USD cost)`);
  }
  return lines;
}

/** Parse + write. Returns a summary shaped for the admin upload dialog. */
async function importWorkbook(buffer, fileName, { user = null, stockSheet, planningSheet } = {}) {
  const parsed = parseWorkbook(buffer, fileName, { stockSheet, planningSheet });
  if (!parsed.merged) return { recognised: false, ...parsed };
  const summary = await writeSheet(parsed.merged, { user, fileName });
  const warnings = [];
  parsed.merged.items.forEach((i) => i.planning.dataIssues.forEach((message) => warnings.push({ row: i.sheetRow, unitId: i.name, message })));
  parsed.merged.sheetIssues.forEach((message) => warnings.push({ row: '-', message }));
  parsed.skipped.forEach((s) => warnings.push({ row: '-', message: `Sheet "${s.sheet}" skipped: ${s.reason}` }));
  return {
    recognised: true,
    report: describe(parsed),
    sheetName: [parsed.stock && parsed.stock.sheetName, parsed.planning && parsed.planning.sheetName].filter(Boolean).join(' + '),
    orders: parsed.merged.orders.length,
    demandLines: parsed.merged.demand.length,
    ...summary,
    warnings,
  };
}

async function main() {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  const argv = process.argv.slice(2);
  const opt = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const optionValues = new Set(['--stock-sheet', '--planning-sheet', '--sheet'].map(opt).filter(Boolean));
  const file = argv.find((a) => !a.startsWith('--') && !optionValues.has(a));
  if (!file) {
    console.error('Usage: npm run import:stock -- "<file.xlsx|.csv>" [--dry-run] [--stock-sheet "Sheet1"] [--planning-sheet "Sep 2026"]');
    process.exit(2);
  }
  const fullPath = path.resolve(file);
  if (!fs.existsSync(fullPath)) {
    console.error(`File not found: ${fullPath}`);
    process.exit(2);
  }
  const options = { stockSheet: opt('--stock-sheet'), planningSheet: opt('--planning-sheet') || opt('--sheet') };
  const buffer = fs.readFileSync(fullPath);
  const parsed = parseWorkbook(buffer, path.basename(fullPath), options);
  describe(parsed).forEach((l) => console.log(l));
  if (!parsed.merged) {
    console.error('\nNo sheet with a recognised inventory layout was found.');
    process.exit(1);
  }

  const issueItems = parsed.merged.items.filter((i) => i.planning.dataIssues.length);
  console.log(`\nData issues (${issueItems.length} items, ${parsed.merged.sheetIssues.length} sheet-level):`);
  issueItems.forEach((i) => i.planning.dataIssues.forEach((m) => console.log(`  row ${i.sheetRow} ${i.name}: ${m}`)));
  parsed.merged.sheetIssues.forEach((m) => console.log(`  ${m}`));

  if (argv.includes('--dry-run')) {
    console.log('\nDry run only - nothing was written.');
    return;
  }
  const mongoose = require('mongoose');
  const connectDB = require('../config/db');
  const Device = require('../models/Device');
  await connectDB(process.env.MONGO_URI || process.env.MONGODB_URI, { retries: 3, delayMs: 2000 });
  try {
    const s = await writeSheet(parsed.merged, { fileName: path.basename(fullPath) });
    console.log(`\nImported: ${s.inserted} new, ${s.updated} updated, ${s.unchanged} unchanged, ${s.skipped} skipped.`);
    const ids = parsed.merged.items.map((i) => i.unitId);
    const stale = await Device.find({ planning: { $exists: true }, unitId: { $nin: ids } }).select('unitId deviceName').lean();
    if (stale.length) {
      console.log(`\n${stale.length} item(s) from earlier imports are not in this file (left unchanged):`);
      stale.slice(0, 20).forEach((d) => console.log(`  ${d.unitId}  ${d.deviceName}`));
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Import failed: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { parseWorkbook, importWorkbook, chooseSheets, merge, describe };
