const { Schema, model } = require('mongoose');

const schema = new Schema({
  revisionId: { type: Schema.Types.ObjectId, ref: 'DocumentationRevision', required: true, immutable: true },
  sectionId: { type: Schema.Types.ObjectId, ref: 'DocumentationSection', required: true, immutable: true },
  parentSectionId: { type: Schema.Types.ObjectId, default: null, immutable: true },
  position: { type: Number, required: true, immutable: true },
  number: { type: String, required: true, immutable: true },
  sectionVersionId: { type: Schema.Types.ObjectId, ref: 'DocumentationSectionVersion', immutable: true },
  sectionRevisionNumber: { type: Number, min: 1, immutable: true },
  // Inline content is retained for manifests created before independent section versions.
  title: { type: String, immutable: true },
  bodyJson: { type: Schema.Types.Mixed, immutable: true },
  applicablePageLink: { type: String, default: null, immutable: true },
  audience: { type: Schema.Types.Mixed, immutable: true },
  contentHash: { type: String, required: true, immutable: true },
  branchHash: { type: String, required: true, immutable: true },
}, { strict: 'throw' });

schema.index({ revisionId: 1, sectionId: 1 }, { unique: true });
schema.index({ revisionId: 1, position: 1 });
module.exports = model('DocumentationRevisionSection', schema);
