const mongoose = require('mongoose');

const toJSON = {
  versionKey: false,
  transform: (_doc, ret) => {
    ret.id = ret._id.toString();
    delete ret._id;
    return ret;
  },
};

/**
 * "Probable upcoming orders" side table of the stock-planning sheet.
 * Replaced as a whole on every import of the same sheet (it is a snapshot, not a ledger).
 */
const upcomingOrderSchema = new mongoose.Schema(
  {
    orderNo: { type: String, default: '' },
    customer: { type: String, default: '' },
    requirement: { type: String, default: '' }, // free text, e.g. "2 CT523c, 32 BE200, 1 MTK7996"
    purpose: { type: String, default: '' },
    owner: { type: String, default: '' },
    sourceSheet: { type: String, index: true },
    sourceRow: Number,
    importedAt: Date,
  },
  { toJSON }
);

/**
 * Demand roll-up table under the upcoming orders (item | per-order breakdown | total),
 * e.g. "Directional antennas | 100+ 32 +12 | 144".
 */
const demandLineSchema = new mongoose.Schema(
  {
    item: { type: String, required: true },
    breakdown: { type: String, default: '' },
    totalQty: { type: Number, default: 0 },
    sourceSheet: { type: String, index: true },
    sourceRow: Number,
    importedAt: Date,
  },
  { toJSON }
);

module.exports = {
  UpcomingOrder: mongoose.model('UpcomingOrder', upcomingOrderSchema),
  DemandLine: mongoose.model('DemandLine', demandLineSchema),
};
