const path = require('path');
const multer = require('multer');
const XLSX = require('xlsx');
const Device = require('../models/Device');
const StockLog = require('../models/StockLog');
const { broadcast } = require('../utils/wsBroadcaster');

const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || 10);
const ALLOWED_EXTENSIONS = ['.xlsx', '.xls', '.csv'];
const MAX_ROWS = Number(process.env.MAX_IMPORT_ROWS || 20000);

/**
 * Column aliases (normalized: lower-case, alphanumerics only). The first alias that
 * matches a sheet header wins, so "Unit ID" beats "Serial Number" for unitId.
 */
const HEADER_ALIASES = {
  deviceKey: ['devicekey', 'key', 'sku', 'partnumber', 'partno', 'itemcode', 'productcode', 'devicecode', 'modelkey'],
  unitId: ['unitid', 'unit', 'unitno', 'unitnumber', 'assetid', 'assettag', 'asset', 'serialnumber', 'serialno', 'serial', 'sn', 'id'],
  hostname: ['hostname', 'host', 'hostnames', 'dnsname', 'networkname'],
  deviceName: ['devicename', 'name', 'device', 'itemname', 'item', 'productname', 'product', 'description', 'title'],
  category: ['category', 'devicetype', 'type', 'itemtype', 'class', 'group'],
  location: ['location', 'room', 'rack', 'shelf', 'bin', 'storage', 'place', 'site'],
  status: ['status', 'state', 'condition'],
  quantity: ['quantity', 'qty', 'count', 'stock', 'stockqty', 'instock', 'onhand', 'units'],
  lowStockThreshold: ['lowstockthreshold', 'lowstock', 'threshold', 'reorderlevel', 'reorderpoint', 'minqty', 'minquantity', 'minimumqty', 'minstock', 'min'],
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      const err = new Error(`Unsupported file type "${ext || 'unknown'}". Upload an .xlsx, .xls or .csv file.`);
      err.status = 400;
      return cb(err);
    }
    return cb(null, true);
  },
});

/** Express middleware wrapping multer so upload errors become clean 400 JSON responses. */
function handleUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE' ? `File too large. Maximum size is ${MAX_UPLOAD_MB} MB.` : err.message;
    return res.status(400).json({ message });
  });
}

const normalizeHeader = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Mongo field names may not contain "." or start with "$". */
const safeFieldName = (h) => String(h).trim().replace(/\./g, '_').replace(/^\$+/, '').slice(0, 80) || 'field';

function buildColumnMap(headers) {
  const normalized = headers.map((h) => ({ original: h, norm: normalizeHeader(h) }));
  const used = new Set();
  const map = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    for (const alias of aliases) {
      const hit = normalized.find((h) => h.norm === alias && !used.has(h.original));
      if (hit) {
        map[field] = hit.original;
        used.add(hit.original);
        break;
      }
    }
  }
  const extras = normalized.filter((h) => !used.has(h.original) && h.norm && !h.norm.startsWith('empty')).map((h) => h.original);
  return { map, extras };
}

function cellToString(value) {
  if (value === undefined || value === null) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).trim();
}

function parseNonNegativeInt(value) {
  const str = cellToString(value).replace(/,/g, '');
  if (str === '') return { value: undefined };
  const n = Number(str);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return { error: `"${str}" is not a whole number >= 0` };
  return { value: n };
}

function extraValue(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  return cellToString(value);
}

/** Reads an uploaded workbook buffer and returns the rows of the inventory sheet. */
function parseWorkbookBuffer(buffer) {
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  if (!workbook.SheetNames.length) throw new Error('The workbook has no sheets');
  const sheetName = workbook.SheetNames.find((n) => /inventory|devices|stock/i.test(n)) || workbook.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '', raw: true });
  return { sheetName, rows };
}

/**
 * Validates + normalizes raw spreadsheet rows into Device documents.
 * Excel row numbers are reported 1-based including the header row.
 */
function normalizeRows(rawRows) {
  const errors = [];
  const warnings = [];
  const byUnitId = new Map();
  if (!rawRows.length) return { docs: [], errors, warnings };

  const headers = Array.from(rawRows.reduce((set, row) => { Object.keys(row).forEach((k) => set.add(k)); return set; }, new Set()));
  const { map, extras } = buildColumnMap(headers);

  if (!map.deviceKey && !map.deviceName) {
    errors.push({ row: 1, reason: 'Missing required column: "Device Key" (or "Device Name")' });
    return { docs: [], errors, warnings, columns: map };
  }

  rawRows.slice(0, MAX_ROWS).forEach((row, index) => {
    const rowNumber = index + 2;
    const get = (field) => (map[field] ? row[map[field]] : undefined);
    const isEmpty = Object.values(row).every((v) => cellToString(v) === '');
    if (isEmpty) return;

    // Blank cells / missing columns are "not provided": they never overwrite existing values on re-import.
    const deviceName = cellToString(get('deviceName')) || undefined;
    let deviceKey = cellToString(get('deviceKey'));
    let deviceKeyDerived = false;
    if (!deviceKey && deviceName) {
      deviceKey = `DEV-${deviceName.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}`;
      deviceKeyDerived = true;
    }
    if (!deviceKey) {
      errors.push({ row: rowNumber, reason: 'Missing Device Key and Device Name' });
      return;
    }

    const hostname = cellToString(get('hostname')) || undefined;
    const location = cellToString(get('location')) || undefined;
    let unitId = cellToString(get('unitId'));
    if (!unitId) unitId = `AUTO-${deviceKey}-${(hostname || location || 'DEFAULT').replace(/\s+/g, '-')}`.toUpperCase();

    const qty = parseNonNegativeInt(get('quantity'));
    if (qty.error) {
      errors.push({ row: rowNumber, unitId, reason: `Invalid quantity: ${qty.error}` });
      return;
    }
    const threshold = parseNonNegativeInt(get('lowStockThreshold'));
    if (threshold.error) warnings.push({ row: rowNumber, unitId, message: `Ignored low-stock threshold: ${threshold.error}` });

    const rawStatus = cellToString(get('status'));
    let status;
    if (rawStatus) {
      status = Device.normalizeStatus(rawStatus);
      if (!status) {
        warnings.push({ row: rowNumber, unitId, message: `Unknown status "${rawStatus}" - kept existing status (new items default to "available")` });
        status = undefined;
      }
    }

    const extraFields = {};
    extras.forEach((header) => {
      const v = extraValue(row[header]);
      if (v !== '' && v !== undefined && v !== null) extraFields[safeFieldName(header)] = v;
    });

    if (byUnitId.has(unitId)) {
      warnings.push({ row: rowNumber, unitId, message: `Duplicate Unit ID in sheet - row ${byUnitId.get(unitId).row} was overwritten` });
    }

    byUnitId.set(unitId, {
      row: rowNumber,
      doc: {
        deviceKey,
        deviceKeyDerived,
        unitId,
        hostname,
        deviceName,
        category: cellToString(get('category')) || undefined,
        location,
        status,
        quantity: qty.value,
        lowStockThreshold: threshold.error ? undefined : threshold.value,
        extraFields,
      },
    });
  });

  if (rawRows.length > MAX_ROWS) {
    warnings.push({ row: MAX_ROWS + 2, message: `Only the first ${MAX_ROWS} rows were processed` });
  }

  return { docs: Array.from(byUnitId.values()).map((v) => v.doc), errors, warnings, columns: map };
}

/**
 * Upserts normalized rows into MongoDB with a single bulkWrite (keyed by unitId),
 * writes StockLog entries for every created/changed record and broadcasts over WebSocket.
 */
async function importRows(rawRows, { user = null, fileName = 'upload.xlsx' } = {}) {
  const { docs, errors, warnings, columns } = normalizeRows(rawRows);
  const base = { totalRows: rawRows.length, columns: columns || {}, errors, warnings };
  if (!docs.length) {
    return { ...base, inserted: 0, updated: 0, unchanged: 0, skipped: errors.length, processed: 0 };
  }

  const existing = await Device.find({ unitId: { $in: docs.map((d) => d.unitId) } }).lean();
  const existingMap = new Map(existing.map((d) => [d.unitId, d]));
  const now = new Date();
  const defaultThreshold = Device.defaultLowStockThreshold();

  const operations = docs.map((doc) => {
    const prev = existingMap.get(doc.unitId);
    const $set = { lastImportedAt: now, lastUpdatedBy: user ? user.name : 'Excel import' };
    const $setOnInsert = { unitId: doc.unitId };
    const setOrDefault = (field, value, insertDefault) => {
      if (value !== undefined) $set[field] = value;
      else $setOnInsert[field] = insertDefault;
    };

    // A derived deviceKey (sheet had no Device Key column) never replaces an existing one.
    setOrDefault('deviceKey', doc.deviceKeyDerived && prev ? undefined : doc.deviceKey, doc.deviceKey);
    setOrDefault('deviceName', doc.deviceName, doc.deviceKey);
    setOrDefault('hostname', doc.hostname, '');
    setOrDefault('location', doc.location, '');
    setOrDefault('category', doc.category, 'Uncategorized');
    setOrDefault('quantity', doc.quantity, 0);
    setOrDefault('status', doc.status, 'available');
    setOrDefault('lowStockThreshold', doc.lowStockThreshold, defaultThreshold);

    // Merge new spreadsheet columns into any extra fields the record already has.
    if (Object.keys(doc.extraFields).length) $set.extraFields = { ...((prev && prev.extraFields) || {}), ...doc.extraFields };
    else if (!prev) $setOnInsert.extraFields = {};

    return { updateOne: { filter: { unitId: doc.unitId }, update: { $set, $setOnInsert }, upsert: true } };
  });

  await Device.bulkWrite(operations, { ordered: false });

  let inserted = 0;
  let updated = 0;
  let unchanged = 0;
  const changedLogs = [];

  docs.forEach((doc) => {
    const prev = existingMap.get(doc.unitId);
    if (!prev) {
      inserted += 1;
      changedLogs.push({ doc, prev: null });
      return;
    }
    const newQty = doc.quantity !== undefined ? doc.quantity : prev.quantity;
    const newStatus = doc.status !== undefined ? doc.status : prev.status;
    const differs = (field) => doc[field] !== undefined && prev[field] !== doc[field];
    const fieldsChanged =
      (!doc.deviceKeyDerived && differs('deviceKey')) ||
      ['deviceName', 'hostname', 'location', 'category', 'lowStockThreshold'].some(differs) ||
      Object.keys(doc.extraFields).some((k) => (prev.extraFields || {})[k] !== doc.extraFields[k]);
    const stockChanged = newQty !== prev.quantity || newStatus !== prev.status;
    if (stockChanged || fieldsChanged) updated += 1;
    else unchanged += 1;
    if (stockChanged) changedLogs.push({ doc, prev, newQty, newStatus });
  });

  if (changedLogs.length) {
    const ids = await Device.find({ unitId: { $in: changedLogs.map((c) => c.doc.unitId) } })
      .select('_id unitId deviceKey hostname deviceName status quantity')
      .lean();
    const idMap = new Map(ids.map((d) => [d.unitId, d]));
    const logs = changedLogs.map(({ doc, prev, newQty, newStatus }) => {
      const current = idMap.get(doc.unitId) || {};
      return {
        deviceId: current._id,
        deviceKey: current.deviceKey || doc.deviceKey,
        unitId: doc.unitId,
        hostname: current.hostname || '',
        deviceName: current.deviceName || doc.deviceName || doc.deviceKey,
        action: prev ? 'import_update' : 'import_create',
        delta: prev ? (newQty - prev.quantity) : (current.quantity ?? 0),
        previousQty: prev ? prev.quantity : null,
        newQty: prev ? newQty : (current.quantity ?? 0),
        previousStatus: prev ? prev.status : null,
        newStatus: prev ? newStatus : (current.status || 'available'),
        updatedBy: user ? user._id : null,
        updatedByName: user ? user.name : 'Excel import',
        role: user ? user.role : 'system',
        source: 'import',
        note: `Imported from ${fileName}`,
        timestamp: now,
      };
    });
    await StockLog.insertMany(logs, { ordered: false });
  }

  const summary = {
    ...base,
    processed: docs.length,
    inserted,
    updated,
    unchanged,
    skipped: errors.length,
  };

  broadcast('inventory_import', {
    fileName,
    inserted,
    updated,
    unchanged,
    skipped: errors.length,
    by: user ? user.name : 'System',
  });

  return summary;
}

/** POST /api/import/excel (admin only, multipart form field "file") */
async function importExcel(req, res) {
  if (!req.file) return res.status(400).json({ message: 'No file uploaded. Send the spreadsheet in the "file" form field.' });

  // Company inventory workbook (stock-count sheet and/or stock-planning sheet) -> workbook importer:
  // picks the right sheets, links items across them, keeps count history, costs, orders and data-quality checks.
  // Lazy require avoids a circular import.
  const { importWorkbook } = require('../utils/workbookImport');
  let result;
  try {
    result = await importWorkbook(req.file.buffer, req.file.originalname, {
      user: req.user,
      stockSheet: req.body && req.body.stockSheet,
      planningSheet: req.body && req.body.planningSheet,
    });
  } catch (err) {
    return res.status(400).json({ message: `Could not import the spreadsheet: ${err.message}` });
  }
  if (result.recognised) {
    const { recognised, ...rest } = result;
    return res.json({ message: 'Inventory workbook imported', layout: 'inventory-workbook', fileName: req.file.originalname, ...rest });
  }

  let parsed;
  try {
    parsed = parseWorkbookBuffer(req.file.buffer);
  } catch (err) {
    return res.status(400).json({ message: `Could not read the spreadsheet: ${err.message}` });
  }
  if (!parsed.rows.length) return res.status(400).json({ message: `Sheet "${parsed.sheetName}" has no data rows` });

  const summary = await importRows(parsed.rows, { user: req.user, fileName: req.file.originalname });
  const status = summary.processed === 0 ? 422 : 200;
  return res.status(status).json({
    message: summary.processed === 0 ? 'No valid rows found in the spreadsheet' : 'Import complete',
    fileName: req.file.originalname,
    sheetName: parsed.sheetName,
    ...summary,
  });
}

/** GET /api/import/sample (admin only) - downloads a ready-to-fill sample_inventory.xlsx */
async function downloadSample(_req, res) {
  // Lazy require avoids a circular import with utils/generateSampleExcel.js
  const { buildSampleWorkbook } = require('../utils/generateSampleExcel');
  const buffer = XLSX.write(buildSampleWorkbook(), { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="sample_inventory.xlsx"');
  return res.send(buffer);
}

module.exports = {
  handleUpload,
  importExcel,
  downloadSample,
  importRows,
  normalizeRows,
  parseWorkbookBuffer,
  HEADER_ALIASES,
};
