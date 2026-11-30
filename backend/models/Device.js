const mongoose = require('mongoose');

/** Lifecycle states a device record can be in. */
const STATUSES = ['available', 'in_use', 'deployed', 'reserved', 'maintenance', 'faulty', 'retired'];

/** Statuses that represent stock sitting in the inventory room (used for low-stock alerts). */
const STOCK_STATUSES = ['available', 'reserved'];

/** Free-text status values seen in company spreadsheets, mapped to canonical statuses. */
const STATUS_ALIASES = {
  available: 'available',
  'in stock': 'available',
  instock: 'available',
  stock: 'available',
  free: 'available',
  spare: 'available',
  new: 'available',
  ok: 'available',
  'in use': 'in_use',
  inuse: 'in_use',
  'checked out': 'in_use',
  checkedout: 'in_use',
  borrowed: 'in_use',
  assigned: 'in_use',
  issued: 'in_use',
  deployed: 'deployed',
  installed: 'deployed',
  production: 'deployed',
  live: 'deployed',
  'in field': 'deployed',
  reserved: 'reserved',
  booked: 'reserved',
  hold: 'reserved',
  'on hold': 'reserved',
  maintenance: 'maintenance',
  repair: 'maintenance',
  'under repair': 'maintenance',
  'in repair': 'maintenance',
  servicing: 'maintenance',
  rma: 'maintenance',
  faulty: 'faulty',
  broken: 'faulty',
  defective: 'faulty',
  damaged: 'faulty',
  dead: 'faulty',
  retired: 'retired',
  decommissioned: 'retired',
  disposed: 'retired',
  scrapped: 'retired',
  eol: 'retired',
};

/** Generic nouns that carry no meaning in an inventory search ("ESP32 boards" -> "ESP32"). */
const GENERIC_SEARCH_WORDS = new Set([
  'board', 'boards', 'device', 'devices', 'unit', 'units', 'item', 'items',
  'piece', 'pieces', 'pcs', 'nos', 'stock', 'inventory', 'thing', 'things',
]);

const SEARCH_FIELDS = ['deviceName', 'deviceKey', 'unitId', 'hostname', 'category', 'location', 'planning.aliases'];

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Very small English singularizer: routers -> router, switches -> switch, batteries -> battery. */
function singularize(word) {
  const w = String(word);
  if (w.length <= 3) return w;
  if (/ies$/i.test(w)) return w.slice(0, -3) + 'y';
  if (/(ches|shes|xes|sses|zes)$/i.test(w)) return w.slice(0, -2);
  if (/ss$/i.test(w) || /us$/i.test(w)) return w;
  if (/s$/i.test(w)) return w.slice(0, -1);
  return w;
}

/** Lower-case letters/digits only: "AX-200 " -> "ax200". */
const compact = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Regex source that ignores case and separators: "ax-200", "AX 200" and "ax200" all match "AX200 Radios";
 * "CT-523c" matches "CT523c". Plurals are reduced first ("pigtails" -> "pigtail").
 */
function flexiblePattern(token) {
  const c = singularize(compact(token));
  if (!c) return null;
  return c.split('').map(escapeRegex).join('[\\s\\-_./()]*');
}

/** Levenshtein distance with an early exit once it exceeds `max`. */
function editDistance(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Does one query word match a device? Substring, typo (edit distance) or shared part-number prefix. */
function fuzzyTokenMatch(token, hayCompact, hayWords) {
  const t = singularize(compact(token));
  if (t.length < 2) return false;
  if (hayCompact.includes(t)) return true;
  const allowed = t.length >= 8 ? 2 : t.length >= 4 ? 1 : 0;
  return hayWords.some((w) => {
    const sw = singularize(w);
    if (allowed && editDistance(t, sw, allowed) <= allowed) return true;
    // Part numbers: "AX200NGW" vs "AX200", "BE200NGWG" vs "BE200"
    let p = 0;
    while (p < t.length && p < sw.length && t[p] === sw[p]) p += 1;
    return p >= 4 && /\d/.test(t.slice(0, p)) && p >= Math.min(t.length, sw.length) * 0.6;
  });
}

function normalizeStatus(value) {
  if (value === undefined || value === null) return null;
  const key = String(value).trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!key) return null;
  return STATUS_ALIASES[key] || STATUS_ALIASES[key.replace(/\s/g, '')] || null;
}

function defaultLowStockThreshold() {
  const n = Number(process.env.LOW_STOCK_DEFAULT_THRESHOLD);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 5;
}

const planningSchema = new mongoose.Schema(
  {
    sourceSheet: String,
    sourceRow: Number,
    serialNo: String,
    supplier: String,
    leadTime: String,
    leadTimeWeeks: Number, // upper bound, e.g. "4-5 weeks" -> 5
    unitCostUsd: Number,
    unitCostInr: Number,
    upcomingRequirement: Number, // "Estimated requirement for upcoming orders"
    requirementKnown: Boolean, // false when the sheet has no requirement column (shortages cannot be computed)
    reorderLevel: Number, // sheet's "Reorder Level" (also copied to lowStockThreshold)
    reorderQty: Number, // sheet's "Order Qty" - how many to order when it hits the reorder level
    manufacturingEstimate: Number, // "Manufacturing team estimated quantity"
    approvedQty: Number, // "... approved quantity"
    approvedCostUsd: Number,
    approvedCostInr: Number,
    stockRecorded: Boolean, // false when "Stock in Hand" was blank or not a number in the sheet
    sheetRemaining: String, // the sheet's own "Stock remaining after the upcoming orders" cell, as written
    inPlanningSheet: Boolean, // true when the item is in the planning sheet (requirement / approvals known)
    inrEstimated: Boolean, // unitCostInr derived from USD with the planning sheet's exchange rate
    stockSource: String, // sheet the current quantity came from
    stockAsOf: String, // YYYY-MM-DD of that count
    planningSheetStock: Number, // the planning sheet's own "Stock in Hand" (when it differs from the stock sheet)
    stockHistory: [{ _id: false, date: String, qty: Number, raw: String }],
    countUnit: String, // 'pieces' | 'packets'
    aliases: [String], // the item's name in other sheets
    notes: [String],
    stockSheetRow: Number,
    dataIssues: [String],
    importedAt: Date,
  },
  { _id: false }
);

const deviceSchema = new mongoose.Schema(
  {
    deviceKey: { type: String, required: [true, 'deviceKey is required'], trim: true, index: true, maxlength: 120 },
    unitId: { type: String, required: [true, 'unitId is required'], trim: true, unique: true, maxlength: 120 },
    hostname: { type: String, trim: true, default: '', index: true, maxlength: 255 },
    deviceName: { type: String, required: [true, 'deviceName is required'], trim: true, maxlength: 255 },
    category: { type: String, trim: true, default: 'Uncategorized', index: true, maxlength: 120 },
    location: { type: String, trim: true, default: '', maxlength: 255 },
    status: { type: String, enum: STATUSES, default: 'available', index: true },
    quantity: {
      type: Number,
      default: 0,
      min: [0, 'Quantity cannot be negative'],
      validate: { validator: Number.isInteger, message: 'Quantity must be a whole number' },
    },
    lowStockThreshold: { type: Number, min: 0, default: defaultLowStockThreshold },
    extraFields: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    // Procurement / planning figures from the stock-planning sheet (utils/importStockSheet.js). Absent for kiosk-only devices.
    planning: { type: planningSchema, default: undefined },
    lastUpdatedBy: { type: String, default: '' },
    lastImportedAt: { type: Date },
  },
  {
    timestamps: true,
    minimize: false,
    toJSON: {
      virtuals: true,
      versionKey: false,
      transform: (_doc, ret) => {
        ret.id = ret._id.toString();
        delete ret._id;
        return ret;
      },
    },
  }
);

deviceSchema.virtual('isLowStock').get(function isLowStock() {
  return STOCK_STATUSES.includes(this.status) && this.quantity <= (this.lowStockThreshold ?? defaultLowStockThreshold());
});

deviceSchema.index({ deviceName: 1 });
deviceSchema.index({ category: 1, deviceName: 1 });

/**
 * Builds a MongoDB filter from free text + structured filters.
 * Every search token must match at least one of deviceName/deviceKey/unitId/hostname/category/location.
 */
function buildSearchFilter({ search, category, status, location, lowStock, statuses } = {}) {
  const and = [];

  if (search && String(search).trim()) {
    let tokens = String(search)
      .trim()
      .split(/[\s,]+/)
      .map((t) => t.replace(/^[^\w-]+|[^\w-]+$/g, ''))
      .filter(Boolean);
    const meaningful = tokens.filter((t) => !GENERIC_SEARCH_WORDS.has(t.toLowerCase()));
    if (meaningful.length) tokens = meaningful;
    tokens.slice(0, 8).forEach((token) => {
      const pattern = flexiblePattern(token);
      if (!pattern) return;
      const rx = new RegExp(pattern, 'i');
      and.push({ $or: SEARCH_FIELDS.map((field) => ({ [field]: rx })) });
    });
  }

  if (category && String(category).trim()) {
    const pattern = flexiblePattern(category);
    if (pattern) and.push({ category: new RegExp(pattern, 'i') });
  }

  if (status && String(status).trim()) {
    const canonical = normalizeStatus(status);
    and.push({ status: canonical || '__invalid_status__' });
  }

  if (Array.isArray(statuses) && statuses.length) {
    and.push({ status: { $in: statuses } });
  }

  if (location && String(location).trim()) {
    and.push({ location: new RegExp(escapeRegex(String(location).trim()), 'i') });
  }

  if (lowStock === true || lowStock === 'true' || lowStock === '1') {
    and.push({ status: { $in: STOCK_STATUSES } });
    and.push({ $expr: { $lte: ['$quantity', { $ifNull: ['$lowStockThreshold', defaultLowStockThreshold()] }] } });
  }

  return and.length ? { $and: and } : {};
}

/** Exact (case-insensitive) lookup by Mongo _id, unitId, deviceKey or hostname. */
async function findByIdentifier(identifier, { limit = 50 } = {}) {
  const id = String(identifier || '').trim();
  if (!id) return [];
  if (/^[a-f0-9]{24}$/i.test(id)) {
    const byId = await this.findById(id);
    if (byId) return [byId];
  }
  const rx = new RegExp(`^${escapeRegex(id)}$`, 'i');
  return this.find({ $or: [{ unitId: rx }, { deviceKey: rx }, { hostname: rx }] })
    .sort({ deviceName: 1, unitId: 1 })
    .limit(limit);
}

/**
 * Natural-language item lookup used by every read path:
 *   1. exact deviceKey / unitId / hostname / id   2. every word matches (case- and separator-insensitive)
 *   3. fuzzy: typos ("antena"), part numbers ("AX200NGW"), partial word sets - best-scoring devices win.
 * Returns { devices, matchType: 'identifier' | 'search' | 'fuzzy' | 'none' }.
 */
async function smartSearch(query, { baseFilter = {}, limit = 100, lean = false } = {}) {
  const q = String(query || '').trim();
  if (!q) return { devices: [], matchType: 'none' };
  const withBase = (f) => (Object.keys(baseFilter).length ? { $and: [baseFilter, f] } : f);
  const run = (f, n = limit) => {
    const cursor = this.find(withBase(f)).sort({ deviceName: 1 }).limit(n);
    return lean ? cursor.lean() : cursor;
  };

  const ids = (await this.findByIdentifier(q, { limit })).map((d) => d._id);
  if (ids.length) return { devices: await run({ _id: { $in: ids } }), matchType: 'identifier' };

  const direct = await run(buildSearchFilter({ search: q }));
  if (direct.length) return { devices: direct, matchType: 'search' };

  let tokens = q.split(/[\s,]+/).map((t) => t.trim()).filter(Boolean);
  const meaningful = tokens.filter((t) => !GENERIC_SEARCH_WORDS.has(t.toLowerCase()));
  if (meaningful.length) tokens = meaningful;
  const all = await this.find(withBase({})).select('_id deviceName category deviceKey unitId hostname planning.aliases').lean();
  const scored = all
    .map((d) => {
      const hay = [d.deviceName, d.category, d.deviceKey, d.unitId, d.hostname, ...((d.planning && d.planning.aliases) || [])].join(' ');
      const hayCompact = compact(hay);
      const hayWords = hay.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      const hits = tokens.filter((t) => fuzzyTokenMatch(t, hayCompact, hayWords)).length;
      return { id: d._id, score: hits / tokens.length };
    })
    .filter((x) => x.score >= 0.5);
  if (!scored.length) return { devices: [], matchType: 'none' };
  const best = Math.max(...scored.map((x) => x.score));
  const bestIds = scored.filter((x) => x.score === best).map((x) => x.id).slice(0, Math.min(limit, 25));
  return { devices: await run({ _id: { $in: bestIds } }), matchType: 'fuzzy' };
}

deviceSchema.statics.smartSearch = smartSearch;
deviceSchema.statics.compact = compact;
deviceSchema.statics.STATUSES = STATUSES;
deviceSchema.statics.STOCK_STATUSES = STOCK_STATUSES;
deviceSchema.statics.SEARCH_FIELDS = SEARCH_FIELDS;
deviceSchema.statics.normalizeStatus = normalizeStatus;
deviceSchema.statics.escapeRegex = escapeRegex;
deviceSchema.statics.singularize = singularize;
deviceSchema.statics.defaultLowStockThreshold = defaultLowStockThreshold;
deviceSchema.statics.buildSearchFilter = buildSearchFilter;
deviceSchema.statics.findByIdentifier = findByIdentifier;

module.exports = mongoose.model('Device', deviceSchema);
