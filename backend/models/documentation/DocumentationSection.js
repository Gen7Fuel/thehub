const { Schema, model } = require('mongoose');
const { audienceSchema, options } = require('./schemaFields');

const schema = new Schema({
  documentId: { type: Schema.Types.ObjectId, ref: 'DocumentationDocument', required: true, immutable: true },
  parentSectionId: { type: Schema.Types.ObjectId, ref: 'DocumentationSection', default: null, immutable: true },
  sortOrder: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  bodyJson: {
    type: Schema.Types.Mixed,
    required: true,
    default: () => ({ type: 'doc', content: [{ type: 'paragraph' }] }),
    validate: {
      validator: (body) => body?.type === 'doc'
        && Array.isArray(body.content)
        && Buffer.byteLength(JSON.stringify(body)) <= 256 * 1024,
      message: 'bodyJson must be a Tiptap document of at most 256 KiB.',
    },
  },
  audienceRestriction: { type: audienceSchema },
  archivedAt: { type: Date, default: null },
}, options);

schema.index({ documentId: 1, parentSectionId: 1, sortOrder: 1, _id: 1 });
module.exports = model('DocumentationSection', schema);
