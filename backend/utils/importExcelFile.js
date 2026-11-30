/**
 * Import a company inventory spreadsheet (.xlsx / .xls / .csv) straight into MongoDB from the command line.
 * Uses exactly the same parsing + upsert logic as the admin "Sync Excel" upload (controllers/importController.js).
 *
 *   node utils/importExcelFile.js "C:\path\to\inventory.xlsx"              -> import
 *   node utils/importExcelFile.js "C:\path\to\inventory.xlsx" --dry-run    -> only show column mapping, errors, warnings
 *   node utils/importExcelFile.js "C:\path\to\inventory.xlsx" --sheet "Sheet2"
 *
 * Re-running is safe: rows are upserted by Unit ID and blank cells never overwrite existing values.
 */
const fs = require('fs');
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const XLSX = require('xlsx');
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const { importRows, normalizeRows, parseWorkbookBuffer } = require('../controllers/importController');

function parseArgs(argv) {
  const args = { file: null, dryRun: false, sheet: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--sheet') args.sheet = argv[(i += 1)];
    else if (!args.file) args.file = a;
  }
  return args;
}

function readRows(file, sheet) {
  const buffer = fs.readFileSync(file);
  if (!sheet) return parseWorkbookBuffer(buffer);
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  if (!workbook.Sheets[sheet]) {
    throw new Error(`Sheet "${sheet}" not found. Available sheets: ${workbook.SheetNames.join(', ')}`);
  }
  return { sheetName: sheet, rows: XLSX.utils.sheet_to_json(workbook.Sheets[sheet], { defval: '', raw: true }) };
}

function printIssues(label, items) {
  if (!items || !items.length) return;
  console.log(`\n${label} (${items.length}):`);
  items.slice(0, 25).forEach((e) => console.log(`  row ${e.row}${e.unitId ? ` [${e.unitId}]` : ''}: ${e.reason || e.message}`));
  if (items.length > 25) console.log(`  ...and ${items.length - 25} more`);
}

async function main() {
  const { file, dryRun, sheet } = parseArgs(process.argv.slice(2));
  if (!file) {
    console.error('Usage: node utils/importExcelFile.js <file.xlsx|.xls|.csv> [--dry-run] [--sheet "Name"]');
    process.exit(2);
  }
  const fullPath = path.resolve(file);
  if (!fs.existsSync(fullPath)) {
    console.error(`File not found: ${fullPath}`);
    process.exit(2);
  }

  const { sheetName, rows } = readRows(fullPath, sheet);
  console.log(`Sheet "${sheetName}": ${rows.length} data row(s)`);
  if (!rows.length) process.exit(1);

  const preview = normalizeRows(rows);
  console.log('\nColumn mapping (database field <- your header):');
  Object.entries(preview.columns || {}).forEach(([field, header]) => console.log(`  ${field.padEnd(18)} <- "${header}"`));
  const extras = Object.keys(rows[0]).filter((h) => !Object.values(preview.columns || {}).includes(h));
  if (extras.length) console.log(`  (stored as extraFields: ${extras.join(', ')})`);
  console.log(`\nValid records: ${preview.docs.length}`);
  printIssues('Errors (rows skipped)', preview.errors);
  printIssues('Warnings', preview.warnings);

  if (dryRun) {
    console.log('\nDry run only - nothing was written. Re-run without --dry-run to import.');
    return;
  }
  if (!preview.docs.length) {
    console.error('\nNothing to import.');
    process.exit(1);
  }

  await connectDB(process.env.MONGO_URI || process.env.MONGODB_URI, { retries: 3, delayMs: 2000 });
  try {
    const summary = await importRows(rows, { fileName: path.basename(fullPath) });
    console.log(
      `\nImport complete: ${summary.inserted} inserted, ${summary.updated} updated, ` +
        `${summary.unchanged} unchanged, ${summary.skipped} skipped.`
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(`Import failed: ${err.message}`);
  process.exit(1);
});
