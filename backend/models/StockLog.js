const mongoose = require('mongoose');

const ACTIONS = ['take_out', 'restock', 'set_quantity', 'status_change', 'import_create', 'import_update'];

/**
 * Real-time audit trail: one document per stock movement / status change,
 * whether it came from the Raspberry Pi kiosk or an admin Excel import.
 */
const stockLogSchema = new mongoose.Schema(
  {
    deviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Device', index: true },
    deviceKey: { type: String, default: '' },
    unitId: { type: String, default: '' },
    hostname: { type: String, default: '' },
    deviceName: { type: String, default: '' },
    action: { type: String, enum: ACTIONS, required: true },
    delta: { type: Number, default: 0 },
    previousQty: { type: Number, default: null },
    newQty: { type: Number, default: null },
    previousStatus: { type: String, default: null },
    newStatus: { type: String, default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: 'System' },
    role: { type: String, enum: ['admin', 'user', 'system'], default: 'system' },
    source: { type: String, enum: ['kiosk', 'import', 'system'], default: 'kiosk' },
    note: { type: String, default: '', maxlength: 500 },
    // Take-out register (kiosk): who physically took / returned the items and for which order or reason.
    personName: { type: String, default: '', index: true },
    reason: { type: String, default: '' }, //          id from config/kioskReasons.json, e.g. customer_order
    reasonLabel: { type: String, default: '' }, //     e.g. "Customer order"
    orderRef: { type: String, default: '', index: true }, // e.g. "Ericsson PO-4471" or "Internal - lab rebuild"
    newStock: { type: Boolean, default: false }, //   true = purchase / delivery coming in (not a return)
    timestamp: { type: Date, default: Date.now, index: true },
  },
  {
    versionKey: false,
    toJSON: {
      transform: (_doc, ret) => {
        ret.id = ret._id.toString();
        delete ret._id;
        return ret;
      },
    },
  }
);

stockLogSchema.index({ deviceId: 1, timestamp: -1 });
stockLogSchema.index({ orderRef: 1, timestamp: -1 });

stockLogSchema.statics.ACTIONS = ACTIONS;

module.exports = mongoose.model('StockLog', stockLogSchema);
