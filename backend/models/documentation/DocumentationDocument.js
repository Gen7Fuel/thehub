const { Schema, model } = require('mongoose');
const { audienceSchema, slug, options, sortOrder, applicablePageLink, visibilityModes, permissionIds, permissionPaths, stationIds } = require('./schemaFields');

const schema = new Schema({
  collectionId: { type: Schema.Types.ObjectId, ref: 'DocumentationCollection', required: true, immutable: true },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  slug,
  sortOrder,
  applicablePageLink,
  visibilityMode: { type: String, enum: visibilityModes, default: 'rolesAndUsers', required: true },
  permissionIds,
  permissionPaths,
  stationIds,
  audienceRestriction: { type: audienceSchema },
  publishedRevisionId: { type: Schema.Types.ObjectId, ref: 'DocumentationRevision', default: null },
  draftRestoreGeneration: { type: Number, default: 0 },
  pendingDraftRestore: {
    type: new Schema({
      revisionId: { type: Schema.Types.ObjectId, required: true },
      token: { type: Schema.Types.ObjectId, required: true },
      requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
      startedAt: { type: Date, required: true },
    }, { _id: false }),
    default: undefined,
  },
  archivedAt: { type: Date, default: null },
  purgeStartedAt: Date,
}, options);

schema.index({ collectionId: 1, slug: 1 }, { unique: true });
module.exports = model('DocumentationDocument', schema);
