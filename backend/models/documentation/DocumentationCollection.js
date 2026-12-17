const { Schema, model } = require('mongoose');
const { audienceSchema, slug, options, sortOrder } = require('./schemaFields');

const schema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 200 },
  slug,
  sortOrder,
  defaultAudience: { type: audienceSchema, required: true, default: () => ({}) },
  archivedAt: { type: Date, default: null },
}, options);

schema.index({ slug: 1 }, { unique: true });
module.exports = model('DocumentationCollection', schema);
