const { Schema, model } = require('mongoose');
const { audienceSchema, options, sortOrder, applicablePageLink, IMAGE_ID, permissionIds, permissionPaths, stationIds } = require('./schemaFields');

function validBody(body) {
  if (body?.type !== 'doc' || !Array.isArray(body.content) || Buffer.byteLength(JSON.stringify(body)) > 256 * 1024) {
    return false;
  }
  const nodes = [...body.content];
  while (nodes.length) {
    const node = nodes.pop();
    if (!node || typeof node.type !== 'string' || node.type === 'documentationImageUpload') return false;
    if (node.type === 'documentationImage' && (
      typeof node.attrs?.imageId !== 'string' || !IMAGE_ID.test(node.attrs.imageId)
      || Object.keys(node.attrs).some((key) => !['imageId', 'alt', 'widthPercent', 'alignment'].includes(key))
      || (node.attrs.alt != null && (typeof node.attrs.alt !== 'string' || node.attrs.alt.length > 200))
      || (node.attrs.widthPercent != null && (
        !Number.isInteger(node.attrs.widthPercent) || node.attrs.widthPercent < 10 || node.attrs.widthPercent > 100
      ))
      || (node.attrs.alignment !== undefined && !['left', 'center', 'right'].includes(node.attrs.alignment))
    )) return false;
    if (Array.isArray(node.content)) for (const child of node.content) nodes.push(child);
  }
  return true;
}

const schema = new Schema({
  documentId: { type: Schema.Types.ObjectId, ref: 'DocumentationDocument', required: true, immutable: true },
  parentSectionId: { type: Schema.Types.ObjectId, ref: 'DocumentationSection', default: null, immutable: true },
  sortOrder,
  draftRestoreGeneration: { type: Number, default: 0 },
  draftRestoreToken: { type: Schema.Types.ObjectId, select: false },
  applicablePageLink,
  permissionIds,
  permissionPaths,
  stationIds,
  title: { type: String, required: true, trim: true, maxlength: 200 },
  bodyJson: {
    type: Schema.Types.Mixed,
    required: true,
    default: () => ({ type: 'doc', content: [{ type: 'paragraph' }] }),
    validate: {
      validator: validBody,
      message: 'Section content must be a Tiptap document of at most 256 KiB with completed image uploads.',
    },
  },
  audienceRestriction: { type: audienceSchema },
  archivedAt: { type: Date, default: null },
  purgeStartedAt: Date,
}, options);

schema.index({ documentId: 1, parentSectionId: 1, sortOrder: 1, _id: 1 });
module.exports = model('DocumentationSection', schema);
