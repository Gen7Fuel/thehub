const mongoose = require('mongoose');

const entry = new mongoose.Schema({
  seq: Number,
  at: Date,
  level: { type: String, enum: ['info', 'warn', 'error'] },
  message: String,
  context: mongoose.Schema.Types.Mixed,
}, { _id: false });

const schema = new mongoose.Schema({
  jobKey: { type: String, required: true },
  status: {
    type: String,
    enum: ['queued', 'running', 'succeeded', 'partial', 'failed', 'skipped', 'interrupted'],
    required: true,
  },
  trigger: { type: String, enum: ['scheduled', 'manual-ui', 'manual-api', 'cli'], required: true },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  site: String,
  params: mongoose.Schema.Types.Mixed,
  expression: String,
  timezone: String,
  scheduledFor: Date,
  requestedAt: { type: Date, required: true },
  startedAt: Date,
  finishedAt: Date,
  durationMs: Number,
  heartbeatAt: Date,
  interruptedAt: Date,
  expiresAt: Date,
  exclusive: Boolean,
  queueJobId: String,
  reason: String,
  logs: { type: [entry], default: [] },
  droppedLogs: { type: Number, default: 0 },
}, { collection: 'cron_job_runs', bufferCommands: false });

schema.index({ jobKey: 1, requestedAt: -1, _id: -1 });
schema.index({ status: 1, trigger: 1, requestedAt: 1 });
schema.index({ status: 1, heartbeatAt: 1 });
schema.index({ jobKey: 1, scheduledFor: 1 }, {
  unique: true,
  partialFilterExpression: { scheduledFor: { $type: 'date' } },
});
schema.index({ jobKey: 1, exclusive: 1 }, {
  unique: true,
  partialFilterExpression: { exclusive: true },
});
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('CronJobRun', schema);
