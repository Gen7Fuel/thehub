const { Schema } = require('mongoose');

const audienceSchema = new Schema({
  roleIds: [{ type: Schema.Types.ObjectId, ref: 'Role' }],
  userIds: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  explicitUsers: { type: Boolean, default: undefined },
}, { _id: false, strict: 'throw' });

const slug = {
  type: String,
  required: true,
  trim: true,
  lowercase: true,
  maxlength: 120,
  match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
};

const options = { timestamps: true, optimisticConcurrency: true, strict: 'throw' };

const sortOrder = { type: Number, default: 0, min: 0, validate: Number.isSafeInteger };
const visibilityModes = ['hubPermissions', 'rolesAndUsers'];
const permissionIds = { type: [Number], default: undefined };
const permissionPaths = { type: Map, of: String, default: undefined, select: true };
const stationIds = { type: [{ type: Schema.Types.ObjectId, ref: 'Location' }], default: undefined };
const IMAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function normalizePageLink(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const input = value.trim();
  if (!/^https?:\/\//i.test(input) || /[\\\s]/.test(input)) return null;
  try {
    const url = new URL(input);
    if (url.username || url.password) return null;
    return input;
  } catch {
    return null;
  }
}

const applicablePageLink = {
  type: String,
  default: null,
  validate: { validator: (value) => value === null || normalizePageLink(value) !== null, message: 'Enter a full HTTP or HTTPS page URL.' },
};

module.exports = { audienceSchema, slug, options, sortOrder, applicablePageLink, normalizePageLink, IMAGE_ID, visibilityModes, permissionIds, permissionPaths, stationIds };
