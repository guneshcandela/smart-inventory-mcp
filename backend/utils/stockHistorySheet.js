/**
 * Parser for the stock-count sheet ("Sheet1" layout): one row per item, one column per stock-count date.
 *
 *   Category | S.No | Name | Supplier | Lead Time | USD Cost | 11-May.2026 | 23.JUNE.2026 | 18-Aug-26 | 8-Sep-26 | (notes)
 *
 * Count cells are often free text ("9+9", "7 white 8 black", "300(8 packets)"). Each is turned into a number where
 * the meaning is clear, and every interpretation is recorded as a data issue so nothing is silently guessed.
 */
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const text = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

const iso = (y, m, d) => {
  const year = y < 100 ? 2000 + y : y;
  const dt = new Date(Date.UTC(year, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null;
};

/** "11-May.2026", "23.JUNE.2026", "8-Sep-26", "30-5-26", "Sep 2026" (-> 1st of month) -> "YYYY-MM-DD" | null */
function parseDateLabel(label) {
  const s = text(label);
  let m = s.match(/^(\d{1,2})[\s.\-/]*([A-Za-z]{3,9})[\s.\-/,]*(\d{2,4})$/);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) return iso(Number(m[3]), MONTHS[m[2].slice(0, 3).toLowerCase()], Number(m[1]));
  m = s.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})$/);
  if (m) return iso(Number(m[3]), Number(m[2]), Number(m[1]));
  m = s.match(/^([A-Za-z]{3,9})[\s.\-/,]*(\d{4})$/);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) return iso(Number(m[2]), MONTHS[m[1].slice(0, 3).toLowerCase()], 1);
  return null;
}

/**
 * Count cell -> { qty, note, issue }.
 * qty null = not counted / unreadable. note = how a non-plain cell was read. issue = could not be read safely.
 */
function parseCount(raw) {
  const s = text(raw);
  if (s === '') return { qty: null };
  if (/^\d+$/.test(s)) return { qty: Number(s) };
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s)) return { qty: null, issue: `"${s}" looks like a date, not a count - ignored` };
  if (!/\d/.test(s)) return { qty: null, issue: `"${s}" is text, not a count - ignored` };
  // Model numbers ("BE200", "7996 boards") are text written in the count column, not quantities.
  if (/[a-z]\d|\d[a-z]/i.test(s.replace(/\d+\s*(?:pcs|nos)\b/gi, '')) || (/[a-z]/i.test(s) && /\d{4,}/.test(s.replace(/\([^)]*\)/g, '')))) {
    return { qty: null, issue: `"${s}" is text, not a count - ignored` };
  }

  const inside = (s.match(/\(([^)]*)\)/g) || []).join(' ');
  const outside = s.replace(/\([^)]*\)/g, ' ');
  const nums = (t) => (t.match(/\d+/g) || []).map(Number);
  const isPacket = (t) => /p[a-z]*ket/i.test(t);

  if (isPacket(s)) {
    // "2 PACKETS(2000)" -> 2000 pieces; "300(8 packets)" -> 300 pieces; "1 PACKET" -> 1 packet (pieces unknown)
    if (isPacket(outside) && nums(inside).length) return { qty: nums(inside)[0], note: `"${s}" read as ${nums(inside)[0]} pieces` };
    if (isPacket(inside) && nums(outside).length) return { qty: nums(outside)[0], note: `"${s}" read as ${nums(outside)[0]} pieces` };
    const n = nums(s)[0];
    return { qty: n, note: `"${s}" is counted in packets (pieces per packet unknown)` };
  }
  if (/^\d+(\s*\+\s*\d+)+$/.test(s)) {
    const total = nums(s).reduce((a, b) => a + b, 0);
    return { qty: total, note: `"${s}" read as ${total}` };
  }
  if (inside) return { qty: null, issue: `"${s}" could not be read as one count - ignored` };
  const all = nums(s);
  if (all.length > 1) {
    const total = all.reduce((a, b) => a + b, 0);
    return { qty: total, note: `"${s}" read as ${total} (sum of the parts)` };
  }
  return { qty: all[0], note: `"${s}" read as ${all[0]}` };
}

function findHeader(rows) {
  for (let r = 0; r < Math.min(rows.length, 10); r += 1) {
    const cells = rows[r].map(norm);
    if (!cells.includes('name') || cells.some((c) => c.startsWith('stockinhand'))) continue;
    const dateCols = rows[r].map((c, i) => ({ i, date: parseDateLabel(c), label: text(c) })).filter((c) => c.date);
    if (dateCols.length >= 2) return { row: r, dateCols };
  }
  return null;
}

/** Returns null when the sheet is not a stock-count sheet. */
function parseStockSheet(rows, sheetName) {
  const header = findHeader(rows);
  if (!header) return null;
  const head = rows[header.row].map(norm);
  const colOf = (...tests) => head.findIndex((h) => h && tests.some((t) => t(h)));
  const col = {
    category: colOf((h) => h === 'category'),
    serialNo: colOf((h) => ['sno', 'slno', 'no', 'serialno'].includes(h)),
    name: colOf((h) => h === 'name' || h === 'itemname'),
    supplier: colOf((h) => h.startsWith('supplier') || h === 'vendor'),
    leadTime: colOf((h) => h.startsWith('leadtime')),
    cost: colOf((h) => h.includes('cost') || h === 'price'),
  };
  const lastDateCol = Math.max(...header.dateCols.map((d) => d.i));
  const dateCols = [...header.dateCols].sort((a, b) => a.date.localeCompare(b.date));
  const cell = (row, i) => (i >= 0 ? text(row[i]) : '');

  const items = [];
  let category = '';
  for (let r = header.row + 1; r < rows.length; r += 1) {
    const row = rows[r];
    if (cell(row, col.category)) category = cell(row, col.category);
    const name = cell(row, col.name);
    if (!name) continue;

    const issues = [];
    const notes = new Set();
    const history = [];
    let countUnit = 'pieces';
    dateCols.forEach(({ i, date }) => {
      const raw = cell(row, i);
      if (!raw) return;
      const c = parseCount(raw);
      if (c.issue) issues.push(`count of ${date}: ${c.issue}`);
      if (c.note) notes.add(c.note);
      if (c.note && /pieces per packet unknown/.test(c.note)) countUnit = 'packets';
      history.push({ date, qty: c.qty ?? null, raw });
    });
    for (let i = lastDateCol + 1; i < row.length; i += 1) if (cell(row, i)) notes.add(`Note: ${cell(row, i)}`);
    const counted = history.filter((h) => h.qty !== null);
    const latest = counted[counted.length - 1] || null;
    const costRaw = cell(row, col.cost).replace(/[^0-9.]/g, '');

    items.push({
      sheetRow: r + 1,
      category: category || 'Uncategorized',
      serialNo: cell(row, col.serialNo),
      name,
      supplier: cell(row, col.supplier),
      leadTime: cell(row, col.leadTime),
      unitCostUsd: costRaw ? Number(costRaw) : null,
      history,
      latest,
      countUnit,
      notes: Array.from(notes),
      issues,
    });
  }
  return { sheetName, kind: 'stock', headerRow: header.row + 1, countDates: dateCols.map((d) => d.date), items };
}

module.exports = { parseStockSheet, parseCount, parseDateLabel };
