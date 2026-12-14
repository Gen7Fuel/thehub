const mongoose = require('mongoose');

const FAILED_STATUSES = ['inactive', 'cancelled', 'lost', 'stolen', 'not_found', 'unknown'];

const schema = new mongoose.Schema({
  eventKey: { type: String, required: true, unique: true, select: false },
  site: { type: String, required: true },
  timezone: { type: String, default: 'America/Toronto' },
  checkedAt: { type: Date, required: true },
  cardLast4: { type: String, required: true, match: /^\d{4}$/ },
  status: { type: String, required: true, enum: FAILED_STATUSES },
  operatorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  hubAccount: { type: String, default: '' },
  fleetId: { type: mongoose.Schema.Types.ObjectId, ref: 'Fleet', default: null },
  fleetCustomerName: { type: String, default: '' },
  notificationStatus: {
    type: String,
    enum: ['pending', 'queued', 'sent', 'failed', 'unknown'],
    default: 'pending',
  },
  notificationAvailableAt: { type: Date, required: true },
  notificationSentAt: Date,
});

schema.index({ site: 1, checkedAt: -1, _id: -1 });
schema.index({ notificationStatus: 1, notificationAvailableAt: 1, _id: 1 });

module.exports = {
  PoFleetCardCheck: mongoose.model('PoFleetCardCheck', schema),
  FAILED_STATUSES,
};
