const { Schema, model } = require('mongoose');

const schema = new Schema({
  documentId: { type: Schema.Types.ObjectId, ref: 'DocumentationDocument', required: true, immutable: true },
  revisionNumber: { type: Number, required: true, min: 1, immutable: true },
  previousRevisionId: { type: Schema.Types.ObjectId, ref: 'DocumentationRevision', default: null, immutable: true },
  reviewId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  publishedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  publishedAt: { type: Date, required: true, immutable: true },
  title: { type: String, required: true, immutable: true },
  applicablePageLink: { type: String, default: null, immutable: true },
  audience: { type: Schema.Types.Mixed, immutable: true },
  revisionNote: { type: String, required: true, maxlength: 1000, immutable: true },
  contentHash: { type: String, required: true, immutable: true },
  titleChanged: { type: Boolean, default: false, immutable: true },
  changes: { type: [Schema.Types.Mixed], default: undefined, immutable: true },
}, { strict: 'throw' });

// Staged candidates can share a number. Only the chain reached from the live pointer is published.
schema.index({ documentId: 1, revisionNumber: -1 });
module.exports = model('DocumentationRevision', schema);
