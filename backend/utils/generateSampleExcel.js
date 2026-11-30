#!/usr/bin/env node
/**
 * Generates sample_inventory.xlsx with 15 realistic lab/IT inventory items.
 *
 *   node utils/generateSampleExcel.js                 -> writes backend/sample_inventory.xlsx
 *   node utils/generateSampleExcel.js ./my.xlsx       -> writes to a custom path
 *   node utils/generateSampleExcel.js --import        -> writes the file AND upserts it into MongoDB
 */
const path = require('path');
const XLSX = require('xlsx');

const COLUMNS = [
  'Device Key',
  'Unit ID',
  'Hostname',
  'Device Name',
  'Category',
  'Location',
  'Status',
  'Quantity',
  'Low Stock Threshold',
  'Vendor',
  'Model',
  'Purchase Date',
  'Unit Cost (USD)',
  'Notes',
];

const SAMPLE_ROWS = [
  {
    'Device Key': 'DEV-ESP32', 'Unit ID': 'UNIT-001', Hostname: 'esp32-lab-01', 'Device Name': 'ESP32-S3 DevKit',
    Category: 'Microcontroller', Location: 'Inventory Room - Shelf A1', Status: 'Available', Quantity: 42, 'Low Stock Threshold': 10,
    Vendor: 'Espressif', Model: 'ESP32-S3-DevKitC-1-N8R8', 'Purchase Date': '2026-03-14', 'Unit Cost (USD)': 15, Notes: 'Wi-Fi + BLE 5 dev boards for IoT prototyping',
  },
  {
    'Device Key': 'DEV-ESP32C3', 'Unit ID': 'UNIT-002', Hostname: 'esp32c3-lab-01', 'Device Name': 'ESP32-C3 SuperMini',
    Category: 'Microcontroller', Location: 'Inventory Room - Shelf A1', Status: 'Available', Quantity: 18, 'Low Stock Threshold': 8,
    Vendor: 'Espressif', Model: 'ESP32-C3-SuperMini', 'Purchase Date': '2026-04-02', 'Unit Cost (USD)': 4.5, Notes: 'RISC-V, compact form factor',
  },
  {
    'Device Key': 'DEV-RPI4', 'Unit ID': 'UNIT-003', Hostname: 'rpi4-lab-01', 'Device Name': 'Raspberry Pi 4 Model B (8GB)',
    Category: 'Single Board Computer', Location: 'Inventory Room - Shelf A2', Status: 'Available', Quantity: 7, 'Low Stock Threshold': 3,
    Vendor: 'Raspberry Pi Ltd', Model: 'RPI4-MODBP-8GB', 'Purchase Date': '2025-11-20', 'Unit Cost (USD)': 75, Notes: 'Includes official PSU',
  },
  {
    'Device Key': 'DEV-ARD-UNO', 'Unit ID': 'UNIT-004', Hostname: 'arduino-uno-01', 'Device Name': 'Arduino Uno R4 WiFi',
    Category: 'Microcontroller', Location: 'Inventory Room - Shelf A2', Status: 'Available', Quantity: 3, 'Low Stock Threshold': 5,
    Vendor: 'Arduino', Model: 'ABX00087', 'Purchase Date': '2025-09-08', 'Unit Cost (USD)': 27.5, Notes: 'Reorder soon',
  },
  {
    'Device Key': 'DEV-RTR-AX55', 'Unit ID': 'UNIT-005', Hostname: 'rtr-core-01', 'Device Name': 'TP-Link Archer AX55 Wi-Fi 6 Router',
    Category: 'Router', Location: 'Lab Rack R1', Status: 'Deployed', Quantity: 4, 'Low Stock Threshold': 1,
    Vendor: 'TP-Link', Model: 'Archer AX55', 'Purchase Date': '2025-06-30', 'Unit Cost (USD)': 89, Notes: 'Test-bed core routers',
  },
  {
    'Device Key': 'DEV-RTR-MT', 'Unit ID': 'UNIT-006', Hostname: 'rtr-edge-01', 'Device Name': 'MikroTik hEX S Router',
    Category: 'Router', Location: 'Lab Rack R1', Status: 'Deployed', Quantity: 2, 'Low Stock Threshold': 1,
    Vendor: 'MikroTik', Model: 'RB760iGS', 'Purchase Date': '2025-07-15', 'Unit Cost (USD)': 69, Notes: 'Edge routing / VLAN lab',
  },
  {
    'Device Key': 'DEV-RTR-ER605', 'Unit ID': 'UNIT-007', Hostname: 'rtr-lab-02', 'Device Name': 'TP-Link ER605 VPN Router',
    Category: 'Router', Location: 'Inventory Room - Shelf B1', Status: 'Available', Quantity: 6, 'Low Stock Threshold': 2,
    Vendor: 'TP-Link', Model: 'ER605 v2', 'Purchase Date': '2026-01-10', 'Unit Cost (USD)': 59, Notes: 'Spare units for customer demos',
  },
  {
    'Device Key': 'DEV-SW-24', 'Unit ID': 'UNIT-008', Hostname: 'sw-floor1-01', 'Device Name': 'Cisco CBS250 24-Port Gigabit Switch',
    Category: 'Switch', Location: 'Lab Rack R2', Status: 'Deployed', Quantity: 3, 'Low Stock Threshold': 1,
    Vendor: 'Cisco', Model: 'CBS250-24T-4G', 'Purchase Date': '2025-05-22', 'Unit Cost (USD)': 310, Notes: 'Floor 1 access layer',
  },
  {
    'Device Key': 'DEV-SW-8', 'Unit ID': 'UNIT-009', Hostname: 'sw-lab-01', 'Device Name': 'Netgear GS308E 8-Port Switch',
    Category: 'Switch', Location: 'Inventory Room - Shelf B2', Status: 'Available', Quantity: 12, 'Low Stock Threshold': 4,
    Vendor: 'Netgear', Model: 'GS308E', 'Purchase Date': '2026-02-18', 'Unit Cost (USD)': 39, Notes: 'Managed plus, desk switches',
  },
  {
    'Device Key': 'DEV-SW-POE', 'Unit ID': 'UNIT-010', Hostname: 'sw-poe-01', 'Device Name': 'Ubiquiti USW-Lite-8-PoE Switch',
    Category: 'Switch', Location: 'Inventory Room - Shelf B2', Status: 'Maintenance', Quantity: 1, 'Low Stock Threshold': 1,
    Vendor: 'Ubiquiti', Model: 'USW-Lite-8-PoE', 'Purchase Date': '2025-10-03', 'Unit Cost (USD)': 109, Notes: 'Port 3 PoE failing - RMA open',
  },
  {
    'Device Key': 'DEV-SNS-DHT22', 'Unit ID': 'UNIT-011', Hostname: 'sensor-dht22-01', 'Device Name': 'DHT22 Temperature & Humidity Sensor',
    Category: 'Sensor', Location: 'Inventory Room - Bin C1', Status: 'Available', Quantity: 65, 'Low Stock Threshold': 15,
    Vendor: 'Aosong', Model: 'AM2302', 'Purchase Date': '2026-03-01', 'Unit Cost (USD)': 3.2, Notes: '',
  },
  {
    'Device Key': 'DEV-SNS-BME280', 'Unit ID': 'UNIT-012', Hostname: 'sensor-bme280-01', 'Device Name': 'BME280 Environmental Sensor',
    Category: 'Sensor', Location: 'Inventory Room - Bin C1', Status: 'Available', Quantity: 4, 'Low Stock Threshold': 10,
    Vendor: 'Bosch Sensortec', Model: 'BME280 breakout', 'Purchase Date': '2025-12-12', 'Unit Cost (USD)': 6.8, Notes: 'Pressure + temp + humidity',
  },
  {
    'Device Key': 'DEV-SNS-PIR', 'Unit ID': 'UNIT-013', Hostname: 'sensor-pir-01', 'Device Name': 'HC-SR501 PIR Motion Sensor',
    Category: 'Sensor', Location: 'Inventory Room - Bin C2', Status: 'Available', Quantity: 0, 'Low Stock Threshold': 5,
    Vendor: 'Generic', Model: 'HC-SR501', 'Purchase Date': '2025-08-19', 'Unit Cost (USD)': 1.9, Notes: 'Out of stock - PO raised',
  },
  {
    'Device Key': 'DEV-SNS-TOF', 'Unit ID': 'UNIT-014', Hostname: 'sensor-tof-01', 'Device Name': 'VL53L0X ToF Distance Sensor',
    Category: 'Sensor', Location: 'Inventory Room - Bin C2', Status: 'Available', Quantity: 22, 'Low Stock Threshold': 6,
    Vendor: 'STMicroelectronics', Model: 'VL53L0X', 'Purchase Date': '2026-01-27', 'Unit Cost (USD)': 5.4, Notes: '',
  },
  {
    'Device Key': 'DEV-AP-WIFI7', 'Unit ID': 'UNIT-015', Hostname: 'ap-wifi7-01', 'Device Name': 'Wi-Fi 7 Tri-Band Access Point',
    Category: 'Access Point', Location: 'Lab Rack R2', Status: 'Deployed', Quantity: 5, 'Low Stock Threshold': 1,
    Vendor: 'Generic OEM', Model: 'BE19000 AP', 'Purchase Date': '2026-05-05', 'Unit Cost (USD)': 449, Notes: 'Wi-Fi 7 throughput test bed',
  },
];

const INSTRUCTIONS = [
  ['Column', 'Required', 'Description'],
  ['Device Key', 'Yes', 'Product/type key shared by identical devices, e.g. DEV-ESP32'],
  ['Unit ID', 'Recommended', 'Unique ID of this stock record - used as the upsert key on re-import'],
  ['Hostname', 'No', 'Network hostname (e.g. esp32-lab-01) - searchable at the kiosk'],
  ['Device Name', 'Yes', 'Human readable name, e.g. ESP32-S3 DevKit'],
  ['Category', 'No', 'Microcontroller, Router, Switch, Sensor, ...'],
  ['Location', 'No', 'Shelf / rack / bin'],
  ['Status', 'No', 'available, in_use, deployed, reserved, maintenance, faulty, retired'],
  ['Quantity', 'No', 'Whole number >= 0 (blank keeps the existing quantity on re-import)'],
  ['Low Stock Threshold', 'No', 'Alert when quantity is at or below this number'],
  ['Any other column', 'No', 'Stored as extraFields on the device (Vendor, Model, Purchase Date, ...)'],
];

function buildSampleWorkbook() {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.json_to_sheet(SAMPLE_ROWS, { header: COLUMNS });
  sheet['!cols'] = COLUMNS.map((col) => ({
    wch: Math.min(48, Math.max(col.length, ...SAMPLE_ROWS.map((r) => String(r[col] ?? '').length)) + 2),
  }));
  sheet['!autofilter'] = { ref: sheet['!ref'] };
  XLSX.utils.book_append_sheet(workbook, sheet, 'Inventory');

  const help = XLSX.utils.aoa_to_sheet(INSTRUCTIONS);
  help['!cols'] = [{ wch: 22 }, { wch: 12 }, { wch: 80 }];
  XLSX.utils.book_append_sheet(workbook, help, 'Instructions');
  return workbook;
}

function getSampleRows() {
  return SAMPLE_ROWS.map((row) => ({ ...row }));
}

function writeSampleFile(outPath = path.join(__dirname, '..', 'sample_inventory.xlsx')) {
  XLSX.writeFile(buildSampleWorkbook(), outPath);
  return outPath;
}

async function importSampleIntoDb() {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  const mongoose = require('mongoose');
  const connectDB = require('../config/db');
  const { importRows } = require('../controllers/importController');

  await connectDB(process.env.MONGO_URI, { retries: 3, delayMs: 2000 });
  const summary = await importRows(getSampleRows(), { user: null, fileName: 'sample_inventory.xlsx' });
  console.log(`✔ Imported sample inventory: ${summary.inserted} inserted, ${summary.updated} updated, ${summary.unchanged} unchanged, ${summary.skipped} skipped`);
  await mongoose.disconnect();
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const outArg = args.find((a) => !a.startsWith('--'));
  const file = writeSampleFile(outArg ? path.resolve(outArg) : undefined);
  console.log(`✔ Sample workbook written to ${file} (${SAMPLE_ROWS.length} items)`);

  if (args.includes('--import')) {
    importSampleIntoDb()
      .then(() => process.exit(0))
      .catch((err) => {
        console.error(`✖ Import failed: ${err.message}`);
        process.exit(1);
      });
  }
}

module.exports = { COLUMNS, SAMPLE_ROWS, buildSampleWorkbook, getSampleRows, writeSampleFile };
