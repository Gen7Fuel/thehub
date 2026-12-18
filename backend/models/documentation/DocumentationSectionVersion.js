const { Schema, model } = require('mongoose');

const schema = new Schema({
  documentId: { type: Schema.Types.ObjectId, ref: 'DocumentationDocument', required: true, immutable: true },
  sectionId: { type: Schema.Types.ObjectId, ref: 'DocumentationSection', required: true, immutable: true },
  revisionNumber: { type: Number, required: true, min: 1, immutable: true },
  title: { type: String, required: true, immutable: true },
  bodyJson: { type: Schema.Types.Mixed, required: true, immutable: true },
  contentHash: { type: String, required: true, immutable: true },
}, { strict: 'throw' });

// Only a committed document manifest makes a candidate part of the section's published history.
schema.index({ documentId: 1, sectionId: 1, revisionNumber: -1 });
module.exports = model('DocumentationSectionVersion', schema);
