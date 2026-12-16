const { Schema, model } = require('mongoose');
const { audienceSchema, slug, options } = require('./schemaFields');

const schema = new Schema({
  collectionId: { type: Schema.Types.ObjectId, ref: 'DocumentationCollection', required: true, immutable: true },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  slug,
  audienceRestriction: { type: audienceSchema },
  publishedRevisionId: { type: Schema.Types.ObjectId, ref: 'DocumentationRevision', default: null },
  archivedAt: { type: Date, default: null },
}, options);

schema.index({ collectionId: 1, slug: 1 }, { unique: true });
module.exports = model('DocumentationDocument', schema);
