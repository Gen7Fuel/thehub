const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  _id: String,
  name: { type: String, required: true },
  description: { type: String, required: true },
  expression: String,
  timezone: String,
  registered: { type: Boolean, required: true },
  trackingEnabled: { type: Boolean, required: true },
  manualEnabled: { type: Boolean, default: false },
  nextRunAt: Date,
}, { collection: 'cron_jobs', timestamps: true, bufferCommands: false });

module.exports = mongoose.model('CronJob', schema);
