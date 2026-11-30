/**
 * Parser + writer for the stock-planning sheet layout ("Sep 2026": Name, Supplier, cost, Stock in Hand,
 * Estimated requirement for upcoming orders, approved quantity, Probable upcoming orders, demand roll-up).
 *
 * Use utils/workbookImport.js (npm run import:stock) to import: it combines this sheet with the stock-count
 * sheet (Sheet1) and decides which sheets of a workbook to use.
 */
const fs = require('fs');
const path = require('path');

const XLSX = require('xlsx');
const { supplierKey } = require('./planningAnalysis');

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const text = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const slug = (s) => text(s).toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Headers accepted for the item name and for the stock count ("Stock in Hand", "Quantity", "Qty", "Current Stock"). */
const NAME_HEADERS = ['name', 'itemname', 'devicename', 'item', 'productname'];
const STOCK_HEADERS = ['quantity', 'qty', 'currentstock', 'stock', 'onhand', 'instock', 'stockqty', 'availablequantity', 'quantityinstock'];
const isStockHeader = (h) => h.startsWith('stockinhand') || STOCK_HEADERS.includes(h);

/** Column header -> field. Matched on normalized header text (prefix match for the long ones). */
const COLUMNS = [
  ['category', (h) => h === 'category'],
  ['serialNo', (h) => ['sno', 'slno', 'serialno', 'no'].includes(h)],
  ['name', (h) => NAME_HEADERS.includes(h)],
  ['supplier', (h) => h.startsWith('supplier') || h === 'vendor'],
  ['leadTime', (h) => h.startsWith('leadtime')],
  ['unitCostUsd', (h) => h.startsWith('costpereachitemusd') || ['unitcostusd', 'usdcost', 'costusd', 'costofeachitem', 'unitcost'].includes(h)],
  ['unitCostInr', (h) => h.startsWith('costpereachiteminr') || h === 'unitcostinr'],
  ['stockInHand', (h) => isStockHeader(h)],
  ['requirement', (h) => h.startsWith('estimatedrequirement')],
  ['remaining', (h) => h.startsWith('stockremaining')],
  ['manufacturingEstimate', (h) => h.startsWith('manufacturing')],
  ['approvedQty', (h) => h.endsWith('approvedquantity') || h === 'approvedqty'],
  ['approvedCostUsd', (h) => h.startsWith('totalcostusd')],
  ['approvedCostInr', (h) => h.startsWith('totalcostinr')],
  ['reorderLevel', (h) => ['reorderlevel', 'reorderpoint', 'reorderat', 'minqty', 'minquantity', 'minimumqty', 'minimumquantity', 'minstock', 'minimumstock', 'lowstockthreshold', 'alertat', 'lowstockalert'].includes(h)],
  ['reorderQty', (h) => ['orderqty', 'orderquantity', 'reorderqty', 'reorderquantity', 'qtytoorder', 'quantitytoorder'].includes(h)],
];

/** "$3,027.00" -> 3027, "?290,592.00" -> 290592, "" -> null, "\" / "#VALUE!" -> NaN */
function parseNumber(value) {
  if (typeof value === 'number') return value;
  const s = text(value);
  if (s === '') return null;
  const cleaned = s.replace(/[^0-9.\-]/g, '');
  if (!/\d/.test(cleaned)) return Number.NaN;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : Number.NaN;
}

/** "4 weeks" -> 4, "4-5 weeks" / "4-5weeks" -> 5, "10days" -> 2, "1 month" -> 5 */
function parseLeadWeeks(value) {
  const nums = (text(value).match(/\d+(?:\.\d+)?/g) || []).map(Number);
  if (!nums.length) return null;
  const n = Math.max(...nums);
  if (/day/i.test(value)) return Math.ceil(n / 7);
  if (/month/i.test(value)) return Math.ceil(n * 4.35);
  return n;
}

function findHeaderRow(rows) {
  for (let r = 0; r < Math.min(rows.length, 15); r += 1) {
    const cells = rows[r].map(norm);
    if (cells.some((c) => NAME_HEADERS.includes(c)) && cells.some((c) => isStockHeader(c))) return r;
  }
  return -1;
}

function parsePlanningSheet(rows, sheetName) {
  const headerRow = findHeaderRow(rows);
  if (headerRow < 0) return null;
  const header = rows[headerRow];
  const col = {};
  header.forEach((h, i) => {
    const n = norm(h);
    const hit = COLUMNS.find(([field, test]) => col[field] === undefined && n && test(n));
    if (hit) col[hit[0]] = i;
  });
  const ordersCol = header.findIndex((h) => norm(h).startsWith('probableupcomingorders'));
  const cell = (row, field) => (col[field] === undefined ? '' : row[col[field]]);

  const items = [];
  const orders = [];
  const demand = [];
  const sheetIssues = [];
  let category = '';
  const seenSerial = new Map();

  for (let r = headerRow + 1; r < rows.length; r += 1) {
    const row = rows[r];
    const sheetRow = r + 1; // 1-based, as Excel shows it
    if (text(cell(row, 'category'))) category = text(cell(row, 'category'));
    const name = text(cell(row, 'name'));

    if (name) {
      const issues = [];
      const stockRaw = text(cell(row, 'stockInHand'));
      let stock = parseNumber(stockRaw);
      let stockRecorded = true;
      if (stock === null) {
        issues.push('Stock in Hand is blank');
        stock = 0;
        stockRecorded = false;
      } else if (Number.isNaN(stock) || stock < 0 || !Number.isInteger(stock)) {
        issues.push(`Stock in Hand is "${stockRaw}" (not a whole number)`);
        stock = 0;
        stockRecorded = false;
      }
      const reqRaw = parseNumber(cell(row, 'requirement'));
      const requirement = Number.isFinite(reqRaw) ? reqRaw : 0;
      const remainingRaw = text(cell(row, 'remaining'));
      const remainingSheet = parseNumber(remainingRaw);
      if (Number.isNaN(remainingSheet)) issues.push(`"Stock remaining" cell shows "${remainingRaw}" (formula error)`);
      else if (stockRecorded && remainingSheet !== null && remainingSheet !== stock - requirement) {
        issues.push(`"Stock remaining" is ${remainingSheet} but stock ${stock} - requirement ${requirement} = ${stock - requirement}`);
      }

      const unitCostUsd = parseNumber(cell(row, 'unitCostUsd'));
      const unitCostInr = parseNumber(cell(row, 'unitCostInr'));
      if (!Number.isFinite(unitCostUsd)) issues.push('Unit cost (USD) missing or unreadable');
      const approvedQty = parseNumber(cell(row, 'approvedQty'));
      const approvedCostUsd = parseNumber(cell(row, 'approvedCostUsd'));
      if (Number.isFinite(approvedQty) && Number.isFinite(unitCostUsd) && Number.isFinite(approvedCostUsd)) {
        const expected = Math.round(approvedQty * unitCostUsd * 100) / 100;
        if (Math.abs(expected - approvedCostUsd) > 0.01) {
          issues.push(`Total cost (USD) is ${approvedCostUsd} but approved qty ${approvedQty} x unit cost ${unitCostUsd} = ${expected}`);
        }
      }

      const serialNo = text(cell(row, 'serialNo'));
      const serialKey = `${category}|${serialNo}`;
      if (serialNo && seenSerial.has(serialKey)) {
        issues.push(`S.No ${serialNo} is used twice in ${category} (also row ${seenSerial.get(serialKey)})`);
      } else if (serialNo) seenSerial.set(serialKey, sheetRow);

      const finite = (n) => (Number.isFinite(n) ? n : undefined);
      items.push({
        sheetRow,
        category: category || 'Uncategorized',
        name,
        unitId: `INV-${slug(category || 'GEN')}-${slug(name)}`.slice(0, 120),
        deviceKey: `DEV-${slug(name)}`.slice(0, 120),
        quantity: stock,
        planning: {
          sourceSheet: sheetName,
          sourceRow: sheetRow,
          serialNo,
          supplier: text(cell(row, 'supplier')),
          leadTime: text(cell(row, 'leadTime')),
          leadTimeWeeks: parseLeadWeeks(cell(row, 'leadTime')) ?? undefined,
          unitCostUsd: finite(unitCostUsd),
          unitCostInr: finite(unitCostInr),
          upcomingRequirement: requirement,
          requirementKnown: col.requirement !== undefined,
          reorderLevel: (() => {
            const n = parseNumber(cell(row, 'reorderLevel'));
            return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
          })(),
          reorderQty: (() => {
            const n = parseNumber(cell(row, 'reorderQty'));
            return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
          })(),
          manufacturingEstimate: finite(parseNumber(cell(row, 'manufacturingEstimate'))) ?? 0,
          approvedQty: finite(approvedQty) ?? 0,
          approvedCostUsd: finite(approvedCostUsd) ?? 0,
          approvedCostInr: finite(parseNumber(cell(row, 'approvedCostInr'))) ?? 0,
          stockRecorded,
          sheetRemaining: remainingRaw,
          dataIssues: issues,
        },
      });
    }

    // Side tables to the right of the stock table.
    if (ordersCol >= 0) {
      const at = (offset) => text(row[ordersCol + offset]);
      const looksLikeRollup = /^\d+$/.test(at(2)) && /^[\d\s+]+$/.test(at(1)) && at(0);
      if (looksLikeRollup) {
        demand.push({ item: at(0), breakdown: at(1), totalQty: Number(at(2)), sourceRow: sheetRow });
        const parts = at(1).split('+').map((p) => Number(p.trim())).filter(Number.isFinite);
        const sum = parts.reduce((a, b) => a + b, 0);
        if (parts.length && sum !== Number(at(2))) sheetIssues.push(`Row ${sheetRow}: demand "${at(0)}" breakdown ${at(1)} = ${sum}, but total says ${at(2)}`);
      } else if (at(0) || at(1)) {
        orders.push({ orderNo: at(-1), customer: at(0), requirement: at(1), purpose: at(2), owner: at(3), sourceRow: sheetRow });
      }
    }
  }

  // Supplier spelling variants ("Mouser Electronics, Inc" vs "Mouser Electronics").
  const bySupplier = new Map();
  items.forEach((i) => {
    if (!i.planning.supplier) return;
    const k = supplierKey(i.planning.supplier);
    if (!bySupplier.has(k)) bySupplier.set(k, new Set());
    bySupplier.get(k).add(i.planning.supplier);
  });
  bySupplier.forEach((names) => {
    if (names.size > 1) sheetIssues.push(`Supplier spelled ${names.size} ways: ${Array.from(names).map((n) => `"${n}"`).join(', ')}`);
  });

  return { sheetName, headerRow: headerRow + 1, columns: col, items, orders, demand, sheetIssues };
}

function readSheetsFromBuffer(buffer, fileName, onlySheet) {
  const workbook = XLSX.read(buffer, { type: 'buffer', raw: false });
  const names = onlySheet ? [onlySheet] : workbook.SheetNames;
  return names.map((name) => {
    if (!workbook.Sheets[name]) throw new Error(`Sheet "${name}" not found. Sheets: ${workbook.SheetNames.join(', ')}`);
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '', raw: false, blankrows: true });
    // A CSV has a single sheet called "Sheet1": name it after the file instead.
    const sheetName = /\.csv$/i.test(fileName) ? path.basename(fileName, path.extname(fileName)) : name;
    return { name: sheetName, rows };
  });
}

function readSheets(file, onlySheet) {
  return readSheetsFromBuffer(fs.readFileSync(file), file, onlySheet);
}

/**
 * Writes merged items (+ the planning sheet's orders and demand roll-up, when present) to MongoDB.
 * Orders and demand lines describe the current plan, so they are replaced as a whole.
 */
async function writeSheet(parsed, { user = null, fileName } = {}) {
  const { importRows } = require('../controllers/importController');
  const Device = require('../models/Device');
  const { UpcomingOrder, DemandLine } = require('../models/PlanningRecord');
  const now = new Date();

  // Records created earlier by the generic Excel importer (AUTO-... ids, no planning data) are the same items:
  // adopt them by name instead of creating duplicates, so their kiosk history stays attached.
  const existingIds = new Set((await Device.find({ unitId: { $in: parsed.items.map((i) => i.unitId) } }).select('unitId').lean()).map((d) => d.unitId));
  const legacy = await Device.find({ planning: { $exists: false } }).select('unitId deviceName').lean();
  const legacyByName = new Map();
  legacy.forEach((d) => {
    const k = norm(d.deviceName);
    if (!legacyByName.has(k)) legacyByName.set(k, []);
    legacyByName.get(k).push(d);
  });
  const adopted = new Set();
  parsed.items.forEach((i) => {
    if (existingIds.has(i.unitId)) return;
    const candidates = legacyByName.get(norm(i.name)) || [];
    if (candidates.length === 1 && !adopted.has(candidates[0].unitId)) {
      i.unitId = candidates[0].unitId;
      adopted.add(i.unitId);
    }
  });

  const summary = await importRows(
    parsed.items.map((i) => ({
      'Device Key': i.deviceKey,
      'Unit ID': i.unitId,
      'Device Name': i.name,
      Category: i.category,
      Quantity: i.quantity,
      // Reorder alert level: the sheet's "Reorder Level"; else the upcoming requirement (full planning sheet);
      // else unchanged / LOW_STOCK_DEFAULT_THRESHOLD.
      'Low Stock Threshold': Number.isFinite(i.planning.reorderLevel)
        ? i.planning.reorderLevel
        : i.planning.requirementKnown === false ? undefined : Math.max(0, i.planning.upcomingRequirement),
    })),
    { fileName: fileName || parsed.sheetName, user }
  );

  await Device.bulkWrite(
    parsed.items.map((i) => {
      const $set = { planning: { ...i.planning, importedAt: now } };
      // The generic importer stored the sheet's columns as text in extraFields; they now live in planning.
      if (adopted.has(i.unitId)) $set.extraFields = {};
      return { updateOne: { filter: { unitId: i.unitId }, update: { $set } } };
    }),
    { ordered: false }
  );
  summary.adoptedExisting = adopted.size;

  if (!parsed.hasPlanning) return summary;
  await UpcomingOrder.deleteMany({});
  await DemandLine.deleteMany({});
  if (parsed.orders.length) await UpcomingOrder.insertMany(parsed.orders.map((o) => ({ ...o, sourceSheet: parsed.sheetName, importedAt: now })));
  if (parsed.demand.length) await DemandLine.insertMany(parsed.demand.map((d) => ({ ...d, sourceSheet: parsed.sheetName, importedAt: now })));
  return summary;
}

module.exports = { parsePlanningSheet, readSheetsFromBuffer, readSheets, writeSheet, parseNumber, parseLeadWeeks, COLUMNS };
