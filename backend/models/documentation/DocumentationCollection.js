const { Schema, model } = require('mongoose');
const { audienceSchema, slug, options, sortOrder } = require('./schemaFields');

const schema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 200 },
  slug,
  sortOrder,
  defaultAudience: { type: audienceSchema, required: true, default: () => ({}) },
  isHubGuide: { type: Boolean, required: true, default: false },
  archivedAt: { type: Date, default: null },
  purgeStartedAt: Date,
}, options);

schema.index({ slug: 1 }, { unique: true });
schema.index({ isHubGuide: 1 }, { unique: true, partialFilterExpression: { isHubGuide: true } });
module.exports = model('DocumentationCollection', schema);
