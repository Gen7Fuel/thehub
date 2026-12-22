const express = require('express');
const multer = require('multer');
const { pipeline } = require('node:stream/promises');
const { isObjectIdOrHexString, Types } = require('mongoose');
const Collection = require('../models/documentation/DocumentationCollection');
const Document = require('../models/documentation/DocumentationDocument');
const Section = require('../models/documentation/DocumentationSection');
const Revision = require('../models/documentation/DocumentationRevision');
const RevisionSection = require('../models/documentation/DocumentationRevisionSection');
const revisions = require('../services/documentationRevisions');
const { WORD_UPLOAD_LIMIT, convertWordDocument } = require('../services/documentationWordPreview');
const Role = require('../models/Role');
const User = require('../models/User');
const Location = require('../models/Location');
const { normalizePageLink, visibilityModes } = require('../models/documentation/schemaFields');
const { documentationPermissionPaths, audienceIncludes, permissionScope } = require('../services/documentationAccess');
const { createHash, randomUUID } = require('node:crypto');
const { logChange } = require('../middleware/changeLogger');
const {
  IMAGE_LIMIT, CONTENT_TYPE, uploadDocumentationImage, downloadDocumentationImage, deleteDocumentationImage, isPendingImageFor,
} = require('../services/documentationImages');
const { hasEffectiveAccess } = require('../middleware/authMiddleware');
const { getPermissionMap } = require('../utils/permissionStore');

const router = express.Router();
const collections = '/collections';
const documents = '/collections/:collectionId/documents';
const sections = '/collections/:collectionId/documents/:documentId/sections';
const collectionPermission = 'docManager.collections';
const documentPermission = `${collectionPermission}.documents`;
const sectionPermission = `${documentPermission}.sections`;
const documentVisibility = `${documentPermission}.edit.visibility`;
const sectionVisibility = `${sectionPermission}.edit.visibility`;
const sectionLink = `${sectionPermission}.edit.linkPage`;
const documentPreview = `${documents}/:documentId/preview`;
const sectionPreview = `${sections}/:sectionId/preview`;
const publishPermission = `${documentPermission}.preview.publish`;
const documentHistoryPermission = `${documentPermission}.preview.viewPreviousVersion`;
const sectionHistoryPermission = `${sectionPermission}.preview.viewPreviousVersion`;
const activeStores = { type: 'store', active: { $ne: false }, isActive: { $ne: false }, archivedAt: null };
const visibilityFields = ['visibilityMode', 'permissionIds', 'audienceRestriction', 'stationIds'];
const hasVisibilityFields = (fields) => visibilityFields.some((key) => Object.hasOwn(fields, key));
const visibilityModeFor = (collection) => collection.isHubGuide ? 'hubPermissions' : 'rolesAndUsers';
// Busboy reports the limit as soon as it reaches this byte count.
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: IMAGE_LIMIT + 1, files: 1 } }).single('image');
const wordUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: WORD_UPLOAD_LIMIT + 1, files: 1, fields: 1, fieldSize: 16 * 1024 } }).single('document');

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function parseImage(req, res, next) {
  imageUpload(req, res, (error) => {
    if (error) {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({ message: status === 413 ? 'Images must be 20 MiB or smaller.' : 'Select one image to upload.' });
    }
    next();
  });
}

function handle(action) {
  return (req, res, next) => Promise.resolve()
    .then(() => action(req, res, next))
    .catch((error) => {
      if (error.status) return res.status(error.status).json({ message: error.message });
      if (error.code === 11000 && error.keyPattern?.isHubGuide) {
        return res.status(409).json({ message: 'Clear the Hub User Guide setting on the current collection first.' });
      }
      if (error.code === 11000 || error.name === 'VersionError') {
        return res.status(409).json({ message: 'The slug already exists or the record changed. Reload and try again.' });
      }
      if (['ValidationError', 'CastError', 'StrictModeError'].includes(error.name)) {
        return res.status(400).json({ message: error.message });
      }
      console.error('Documentation CRUD failed:', error);
      return res.status(500).json({ message: 'Documentation request failed.' });
    });
}

// Draft CRUD uses the module permission until action-specific permissions are added.
function canUsePermission(req, path) {
  const permissions = getPermissionMap();
  const parts = path.split('.');
  for (let depth = 1; depth <= parts.length; depth++) {
    const name = parts.slice(0, depth).join('.');
    const id = permissions.get(name);
    if (!req.user || id == null || !hasEffectiveAccess(req.user, req.user.role, id)) {
      return false;
    }
  }
  return true;
}

function assertPermission(req, path) {
  if (!canUsePermission(req, path)) fail(403, `Access denied for ${path}.`);
}

const permit = (path) => handle((req, res, next) => {
  assertPermission(req, path);
  next();
});

router.use(permit('docManager'), (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

router.get('/visibility-options', handle(async (req, res) => {
  const { sectionId, documentId, collectionId } = req.query;
  const isSection = sectionId !== undefined;
  const isCollection = collectionId !== undefined;
  assertPermission(req, isSection ? sectionVisibility : isCollection ? `${collectionPermission}.edit` : documentVisibility);
  let ancestors;
  let collection;
  let document;
  for (const id of [sectionId, documentId, collectionId]) {
    if (id !== undefined && (typeof id !== 'string' || !isObjectIdOrHexString(id))) fail(400, 'Invalid documentation ID.');
  }
  if ([sectionId, documentId, collectionId].filter((id) => id !== undefined).length > 1) {
    fail(400, 'Choose one visibility scope.');
  }
  if (isSection) {
    const section = await activeRecord(Section, { _id: sectionId });
    document = await activeRecord(Document, { _id: section.documentId });
    collection = await activeRecord(Collection, { _id: document.collectionId });
    ancestors = await visibilityAncestors(document, section.parentSectionId);
  } else if (documentId !== undefined) {
    document = await activeRecord(Document, { _id: documentId });
    collection = await activeRecord(Collection, { _id: document.collectionId });
  } else if (isCollection) {
    collection = await activeRecord(Collection, { _id: collectionId });
  }
  const paths = documentationPermissionPaths();
  const { allowed: scopedPermissions, heads } = permissionScope(paths, ancestors ?? []);
  const branches = heads.size > 1 ? [...heads] : [];
  const roleMode = !document || visibilityModeFor(collection) === 'rolesAndUsers';
  const [roles, users, stations] = await Promise.all([
    Role.find({}, 'role_name').sort({ role_name: 1 }).lean(),
    roleMode ? eligibleAudienceUsers(isCollection ? undefined : collection, ancestors) : [],
    Location.find(activeStores, 'stationName').sort({ stationName: 1 }).lean(),
  ]);
  const userRoles = new Set(users.map((user) => String(user.role)));
  res.json({
    permissions: [...scopedPermissions].map((id) => ({ path: paths.get(id), id })).sort((a, b) => a.path.localeCompare(b.path)),
    permissionBranches: branches.map((id) => ({ path: paths.get(id), id })),
    roles: roles.filter((role) => userRoles.has(String(role._id)))
      .map((role) => ({ _id: role._id, name: role.role_name })),
    users,
    stations,
    permissionLeaf: isSection && ancestors.some((node) => node.permissionIds?.length) && !scopedPermissions.size && !branches.length,
  });
}));

for (const name of ['collectionId', 'documentId', 'sectionId', 'revisionId', 'imageSectionId']) {
  router.param(name, (req, res, next, id) => {
    if (!isObjectIdOrHexString(id)) return res.status(400).json({ message: 'Invalid documentation ID.' });
    next();
  });
}

function locked(action) {
  return handle((req, res) => revisions.withDocumentationWrite(req.params.collectionId, async () => {
    await loadCollection(req, res, () => {});
    if (req.params.documentId) await loadDocument(req, res, () => {}, true);
    return action(req, res);
  }));
}

async function findRecord(Model, filter) {
  const record = await Model.findOne(filter);
  if (!record) fail(404, 'Documentation record not found.');
  return record;
}

function activeRecord(Model, filter) {
  return findRecord(Model, { ...filter, archivedAt: null });
}

function requireActive(...records) {
  if (records.some((record) => record.archivedAt)) {
    fail(409, 'Unarchive the collection or document before making changes.');
  }
}

function loadCollection(req, res, next) {
  return findRecord(Collection, { _id: req.params.collectionId }).then((collection) => {
    req.documentationCollection = collection;
    next();
  });
}

async function loadDocument(req, res, next, holdsLock = false) {
  const filter = {
    _id: req.params.documentId,
    collectionId: req.documentationCollection.id,
  };
  let document = await findRecord(Document, filter);
  if (document.pendingDraftRestore) {
    const resume = async () => {
      const fresh = await findRecord(Document, filter);
      const restored = await revisions.finishDocumentRestore(fresh);
      if (!restored) return fresh;
      const result = await findRecord(Document, filter);
      await logDraftRestore(req, result, restored, true);
      return result;
    };
    document = holdsLock ? await resume() : await revisions.withDocumentationWrite(filter.collectionId, resume);
  }
  document.visibilityMode = visibilityModeFor(req.documentationCollection);
  req.documentationDocument = document;
  next();
}

async function draftSection(document, sectionId, active = false) {
  const find = active ? activeRecord : findRecord;
  const section = await find(Section, { _id: sectionId, documentId: document._id });
  if (!active) return section;
  let parentId = section.parentSectionId;
  while (parentId) {
    const parent = await find(Section, { _id: parentId, documentId: document._id });
    parentId = parent.parentSectionId;
  }
  return section;
}

function imageIds(body) {
  const ids = new Set();
  const pending = Array.isArray(body?.content) ? [...body.content] : [];
  while (pending.length) {
    const node = pending.pop();
    if (node?.type === 'documentationImage' && typeof node.attrs?.imageId === 'string') ids.add(node.attrs.imageId);
    if (Array.isArray(node?.content)) for (const child of node.content) pending.push(child);
  }
  return ids;
}

function validateVisibility(fields, record) {
  if (Object.hasOwn(fields, 'visibilityMode') && !visibilityModes.includes(fields.visibilityMode)) {
    fail(400, 'Choose a valid visibility mode.');
  }
  if (Object.hasOwn(fields, 'permissionIds')) {
    const paths = documentationPermissionPaths();
    if (!Array.isArray(fields.permissionIds) || !fields.permissionIds.every(
      (id) => Number.isSafeInteger(id) && paths.has(id),
    )) fail(400, 'Choose permission IDs from the current permission tree.');
    fields.permissionIds = [...new Set(fields.permissionIds)];
    for (const id of fields.permissionIds) {
      const previous = record?.permissionPaths;
      const original = previous instanceof Map ? previous.get(String(id)) : previous?.[id];
      if (original && original !== paths.get(id)) {
        fail(400, 'Remove any replaced permissions and save before linking them to a new permission path.');
      }
    }
    fields.permissionPaths = Object.fromEntries(fields.permissionIds.map((id) => [String(id), paths.get(id)]));
  }
  for (const key of ['defaultAudience', 'audienceRestriction']) {
    if (!Object.hasOwn(fields, key) || fields[key] === undefined) continue;
    const audience = fields[key];
    if (!audience || typeof audience !== 'object' || Array.isArray(audience)
      || Object.entries(audience).some(([field, ids]) => field === 'explicitUsers'
        ? typeof ids !== 'boolean'
        : !['roleIds', 'userIds'].includes(field) || !Array.isArray(ids)
          || !ids.every((id) => typeof id === 'string' && isObjectIdOrHexString(id)))) {
      fail(400, 'Choose valid roles or users.');
    }
  }
}

async function visibilityAncestors(document, parentId) {
  const ancestors = [];
  const visited = new Set();
  while (parentId) {
    const key = String(parentId);
    if (visited.has(key)) fail(409, 'The section hierarchy is invalid.');
    visited.add(key);
    const parent = await findRecord(Section, { _id: parentId, documentId: document._id });
    ancestors.push(parent);
    parentId = parent.parentSectionId;
  }
  return [document, ...ancestors.reverse()];
}

async function eligibleAudienceUsers(collection, ancestors = []) {
  const users = await User.find({ is_active: { $ne: false } }, 'firstName lastName role')
    .sort({ firstName: 1, lastName: 1, _id: 1 }).lean();
  return users.filter((user) => (collection?.isHubGuide || audienceIncludes(collection?.defaultAudience, user))
    && ancestors.every((item) => audienceIncludes(item.audienceRestriction, user)));
}

async function validateSectionVisibility(fields, collection, document, parentId, current) {
  if (!Object.hasOwn(fields, 'permissionIds') && !Object.hasOwn(fields, 'audienceRestriction')) return;
  const ancestors = await visibilityAncestors(document, parentId);
  if (fields.permissionIds?.length) {
    const previous = new Set(current?.permissionIds ?? []);
    const { allowed, heads } = permissionScope(documentationPermissionPaths(), ancestors);
    if (document.visibilityMode !== 'hubPermissions'
      || fields.permissionIds.some((id) => !allowed.has(id) && !(heads.size > 1 && heads.has(id)) && !previous.has(id))) {
      fail(400, 'Choose permissions below the parent permission branches.');
    }
  }
  if (fields.audienceRestriction && document.visibilityMode === 'hubPermissions') {
    const { explicitUsers, roleIds, userIds } = fields.audienceRestriction;
    if (explicitUsers || roleIds?.length || userIds?.length) fail(400, 'This document uses Hub permissions.');
  }
  if (Object.hasOwn(fields, 'audienceRestriction')) {
    fields.audienceRestriction = await normalizeAudience(fields.audienceRestriction, collection, ancestors, current?.audienceRestriction);
  }
}

async function normalizeAudience(audience, collection, ancestors, prior) {
  if (!audience) return;
  const roles = new Set((audience.roleIds ?? []).map((id) => id.toLowerCase()));
  const selected = new Set((audience.userIds ?? []).map((id) => id.toLowerCase()));
  if (!audience.explicitUsers && !roles.size && !selected.size) {
    return;
  }
  // Keep untouched legacy rules intact. New audiences enumerate eligible users.
  if (!audience.explicitUsers && prior && !prior.explicitUsers
    && roles.size === prior.roleIds?.length && prior.roleIds.every((id) => roles.has(String(id)))
    && selected.size === prior.userIds?.length && prior.userIds.every((id) => selected.has(String(id)))) return audience;

  const eligible = await eligibleAudienceUsers(collection, ancestors);
  const available = new Map(eligible.map((user) => [String(user._id), user]));
  const eligibleRoles = new Set(eligible.map((user) => String(user.role)));
  if ([...selected].some((id) => !available.has(id)) || [...roles].some((id) => !eligibleRoles.has(id))) {
    fail(400, 'Choose only roles and users available from the parent audience.');
  }
  if (!audience.explicitUsers) {
    for (const user of eligible) if (roles.has(String(user.role))) selected.add(String(user._id));
  }
  return {
    explicitUsers: true,
    userIds: [...selected],
    roleIds: [...new Set([...selected].map((id) => available.get(id).role).filter(Boolean).map(String))],
  };
}

function stationScope(parent, selected) {
  if (!selected?.length) return parent;
  const own = new Set(selected.map(String));
  return parent ? new Set([...own].filter((id) => parent.has(id))) : own;
}

// Reader visibility will require a station match in addition to the role/user or Hub permission rule.
async function validateStationRestriction(fields, document, section) {
  if (!Object.hasOwn(fields, 'stationIds')) return;
  if (!Array.isArray(fields.stationIds) || !fields.stationIds.every(
    (id) => typeof id === 'string' && isObjectIdOrHexString(id),
  )) fail(400, 'Choose valid stations.');

  const ids = [...new Set(fields.stationIds.map((id) => id.toLowerCase()))].sort();
  fields.stationIds = ids;
  const existing = (section ?? document).stationIds?.map(String).sort() ?? [];
  if (ids.length === existing.length && ids.every((id, index) => id === existing[index])) return;

  if (ids.length && await Location.countDocuments({ ...activeStores, _id: { $in: ids } }) !== ids.length) {
    fail(400, 'Choose active store locations.');
  }
  const all = await Section.find({ documentId: document._id }, 'parentSectionId stationIds').lean();
  const sectionsById = new Map(all.map((item) => [String(item._id), item]));
  let inherited;
  if (section) {
    inherited = stationScope(undefined, document.stationIds);
    const visited = new Set([String(section._id)]);
    let parentId = section.parentSectionId;
    while (parentId) {
      const key = String(parentId);
      const parent = sectionsById.get(key);
      if (!parent || visited.has(key)) fail(409, 'The section hierarchy is invalid.');
      visited.add(key);
      inherited = stationScope(inherited, parent.stationIds);
      parentId = parent.parentSectionId;
    }
  }
  if (inherited && ids.some((id) => !inherited.has(id))) {
    fail(400, 'Choose stations allowed by the parent.');
  }
  const next = stationScope(inherited, ids);
  if (!next) return;
  const byParent = new Map();
  for (const item of all) {
    const key = item.parentSectionId ? String(item.parentSectionId) : null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(item);
  }
  const pending = [...(byParent.get(section ? String(section._id) : null) ?? [])];
  while (pending.length) {
    const item = pending.pop();
    if (item.stationIds?.some((id) => !next.has(String(id)))) {
      fail(409, 'Update descendant station selections before narrowing this station restriction.');
    }
    for (const child of byParent.get(String(item._id)) ?? []) pending.push(child);
  }
}

async function nextSectionOrder(documentId, parentSectionId) {
  const last = await Section.findOne({ documentId, parentSectionId }).sort({ sortOrder: -1 }).lean();
  return (last?.sortOrder ?? -1) + 1;
}

function editable(body, fields) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Expected a JSON object.');
  const entries = Object.entries(body);
  if (!entries.length || entries.some(([key]) => !fields.includes(key))) {
    fail(400, 'Supply at least one editable field and omit system-managed fields.');
  }
  const values = { ...body };
  if (values.audienceRestriction === null) values.audienceRestriction = undefined;
  if (Object.hasOwn(values, 'applicablePageLink')) {
    const link = values.applicablePageLink;
    if (link === null || (typeof link === 'string' && !link.trim())) {
      values.applicablePageLink = null;
    } else {
      values.applicablePageLink = normalizePageLink(link);
      if (values.applicablePageLink === null) fail(400, 'Enter a full HTTP or HTTPS page URL.');
    }
  }
  return values;
}

function auditState(record) {
  const { name, title, slug, defaultAudience, isHubGuide, visibilityMode, permissionIds, audienceRestriction,
    applicablePageLink, archivedAt, sortOrder, parentSectionId, bodyJson, stationIds } = record;
  return { name, title, slug, defaultAudience, isHubGuide, visibilityMode, permissionIds, audienceRestriction,
    applicablePageLink, archivedAt, sortOrder, parentSectionId, stationIds,
    contentHash: bodyJson && createHash('sha256').update(JSON.stringify(bodyJson)).digest('hex'),
  };
}

function audit(req, kind, action, record, before, statusCode, options) {
  return logChange(req, {
    action, resourceType: `documentation${kind}`, resourceId: record?._id,
    resourceStore: 'mongodb', success: true, statusCode, source: 'docManager',
    method: req.method, path: req.originalUrl, before,
    after: record && auditState(record), ...options,
  });
}

function logDraftRestore(req, document, restored, recovered = false) {
  return audit(req, 'Document', 'update', document, undefined, 200, {
    after: { sourceRevisionId: restored.revisionId, draftRestoreGeneration: document.draftRestoreGeneration },
    message: `Document draft restored from ${restored.label}.`,
    ...(recovered ? { actor: { userId: restored.requestedBy, username: undefined, role: undefined,
      locationId: undefined, locationName: undefined } } : {}),
  });
}

async function update(record, req, res, fields, kind, visibilityPermission) {
  const values = editable(req.body, fields);
  if (visibilityPermission && hasVisibilityFields(values)) {
    assertPermission(req, visibilityPermission);
  }
  validateVisibility(values, record);
  if (kind === 'Collection' && Object.hasOwn(values, 'isHubGuide')) {
    if (typeof values.isHubGuide !== 'boolean') fail(400, 'Hub User Guide must be true or false.');
    if (values.isHubGuide && !record.isHubGuide) {
      await Collection.init();
      if (await Collection.exists({ isHubGuide: true, _id: { $ne: record._id } })) {
        fail(409, 'Clear the Hub User Guide setting on the current collection first.');
      }
      if (await Document.exists({ collectionId: record._id, visibilityMode: { $ne: 'hubPermissions' } })) {
        fail(409, 'Choose an empty collection or one whose documents already use Hub permissions.');
      }
    }
  }
  if (kind === 'Collection' && Object.hasOwn(values, 'defaultAudience')) {
    if (values.isHubGuide ?? record.isHubGuide) fail(400, 'The Hub User Guide has no collection audience.');
    values.defaultAudience = await normalizeAudience(values.defaultAudience, undefined, [], record.defaultAudience) ?? {};
  }
  if (kind === 'Document') {
    const mode = visibilityModeFor(req.documentationCollection);
    if (Object.hasOwn(values, 'visibilityMode') && values.visibilityMode !== mode) {
      fail(400, mode === 'hubPermissions' ? 'Documents in the Hub User Guide must use Hub permissions.'
        : 'Documents outside the Hub User Guide must use Roles and users.');
    }
    if (mode === 'rolesAndUsers' && values.permissionIds?.length) fail(400, 'Hub permissions are available only in the Hub User Guide.');
    if (Object.hasOwn(values, 'audienceRestriction')) {
      const audience = values.audienceRestriction;
      if ((values.visibilityMode ?? record.visibilityMode) === 'hubPermissions'
        && (audience?.explicitUsers || audience?.roleIds?.length || audience?.userIds?.length)) {
        fail(400, 'This document uses Hub permissions.');
      }
      values.audienceRestriction = await normalizeAudience(audience, req.documentationCollection, [], record.audienceRestriction);
    }
    await validateStationRestriction(values, record);
  }
  const before = auditState(record);
  record.set(values);
  await record.save();
  await audit(req, kind, 'update', record, before, 200);
  res.json(record);
}

async function archive(req, res, kind, record, nextOrder) {
  const before = auditState(record);
  if (nextOrder !== undefined) record.sortOrder = nextOrder;
  record.archivedAt = new Date();
  await record.save();
  await audit(req, kind, 'delete', record, before, 204, { message: `${kind} archived.` });
  res.sendStatus(204);
}

async function restore(req, res, kind, record, nextOrder) {
  if (record.purgeStartedAt) fail(409, 'Permanent deletion has already started.');
  if (record.archivedAt) {
    const before = auditState(record);
    if (nextOrder !== undefined) record.sortOrder = nextOrder;
    record.archivedAt = null;
    await record.save();
    await audit(req, kind, 'update', record, before, 200, { message: `${kind} restored.` });
  }
  res.json(record);
}

function activeFirst(records) {
  return records.sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)));
}

async function listOrdered(Model, filter, nameField) {
  const records = await Model.find(filter).sort({ [nameField]: 1, _id: 1 }).lean();
  records.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  return activeFirst(records);
}

async function createOrdered(Model, filter, fields, nameField) {
  const base = typeof fields[nameField] === 'string'
    ? fields[nameField].normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').slice(0, 100).replace(/^-|-$/g, '')
    : '';
  const last = await Model.findOne(filter).sort({ sortOrder: -1 }).lean();
  const slug = fields.slug ?? (base && !await Model.exists({ ...filter, slug: base })
    ? base : `${base || 'draft'}-${randomUUID().slice(0, 8)}`);
  return Model.create({ ...fields, ...filter, slug, sortOrder: (last?.sortOrder ?? 0) + 1 });
}

async function reorder(Model, scope, nameField, kind, req, res) {
  const { sourceId, targetId } = req.body ?? {};
  if (!isObjectIdOrHexString(sourceId) || !isObjectIdOrHexString(targetId)) fail(400, 'Invalid item ID.');
  const filter = { ...scope, archivedAt: null };
  const items = await listOrdered(Model, filter, nameField);
  const from = items.findIndex((item) => String(item._id) === sourceId);
  const to = items.findIndex((item) => String(item._id) === targetId);
  if (from < 0 || to < 0) fail(400, 'Choose active items from the same list.');
  if (from !== to) {
    const before = items.map((item) => String(item._id));
    items.splice(to, 0, items.splice(from, 1)[0]);
    const writes = items.flatMap((item, index) => item.sortOrder === index ? [] : [{
      updateOne: {
        filter: { ...filter, _id: item._id },
        update: { $set: { sortOrder: index }, $inc: { __v: 1 } },
      },
    }]);
    if (writes.length) {
      await Model.bulkWrite(writes);
      const after = items.map((item) => String(item._id));
      await audit(req, kind, 'update', null, { order: before }, 204, {
        resourceIds: after, after: { order: after }, message: `${kind} order updated.`,
      });
    }
  }
  res.sendStatus(204);
}

const collectionFields = ['name', 'slug', 'defaultAudience'];
const documentCreateFields = ['title', 'slug', 'applicablePageLink'];
const documentFields = [...documentCreateFields, ...visibilityFields];
const sectionCreateFields = ['title', 'bodyJson', 'audienceRestriction', 'applicablePageLink', 'permissionIds'];
const sectionFields = [...sectionCreateFields, 'stationIds'];

router.get(collections, permit(collectionPermission), handle(async (req, res) => {
  res.json(await listOrdered(Collection, {}, 'name'));
}));

router.post(collections, permit(`${collectionPermission}.add`), handle(async (req, res) => {
  const fields = editable(req.body, collectionFields);
  validateVisibility(fields);
  if (Object.hasOwn(fields, 'defaultAudience')) fields.defaultAudience = await normalizeAudience(fields.defaultAudience) ?? {};
  const collection = await createOrdered(Collection, {}, fields, 'name');
  await audit(req, 'Collection', 'create', collection, undefined, 201);
  res.status(201).json(collection);
}));
router.patch(`${collections}/order`, permit(`${collectionPermission}.edit`),
  handle((req, res) => reorder(Collection, {}, 'name', 'Collection', req, res)));

router.use(`${collections}/:collectionId`, permit(collectionPermission), handle(loadCollection));
router.get(`${collections}/:collectionId`, (req, res) => res.json(req.documentationCollection));
router.patch(`${collections}/:collectionId`, permit(`${collectionPermission}.edit`), locked((req, res) => {
  requireActive(req.documentationCollection);
  return update(req.documentationCollection, req, res, [...collectionFields, 'isHubGuide'], 'Collection');
}));
router.delete(`${collections}/:collectionId`, permit(`${collectionPermission}.archive`), locked((req, res) => {
  requireActive(req.documentationCollection);
  return archive(req, res, 'Collection', req.documentationCollection);
}));
router.post(`${collections}/:collectionId/restore`, permit(`${collectionPermission}.archive`),
  locked((req, res) => restore(req, res, 'Collection', req.documentationCollection)));

router.get(documents, permit(documentPermission), handle(async (req, res) => {
  const items = await listOrdered(Document, { collectionId: req.documentationCollection.id }, 'title');
  const visibilityMode = visibilityModeFor(req.documentationCollection);
  res.json((await revisions.flagDocumentDrafts(items)).map((item) => ({ ...item, visibilityMode })));
}));

router.post(documents, permit(`${documentPermission}.add`), locked(async (req, res) => {
  requireActive(req.documentationCollection);
  const fields = editable(req.body, documentCreateFields);
  fields.visibilityMode = visibilityModeFor(req.documentationCollection);
  const document = await createOrdered(Document, { collectionId: req.documentationCollection.id }, fields, 'title');
  await audit(req, 'Document', 'create', document, undefined, 201);
  res.status(201).json(document);
}));
router.patch(`${documents}/order`, permit(`${documentPermission}.edit`), handle((req, res) => {
  requireActive(req.documentationCollection);
  return reorder(Document, { collectionId: req.documentationCollection.id }, 'title', 'Document', req, res);
}));

router.use(`${documents}/:documentId`, permit(documentPermission), handle(loadDocument));
router.get(`${documents}/:documentId`, (req, res) => res.json(req.documentationDocument));
router.patch(`${documents}/:documentId`, permit(`${documentPermission}.edit`), locked((req, res) => {
  requireActive(req.documentationCollection, req.documentationDocument);
  return update(req.documentationDocument, req, res, documentFields, 'Document', documentVisibility);
}));
router.delete(`${documents}/:documentId`, permit(`${documentPermission}.archive`), locked((req, res) => {
  requireActive(req.documentationCollection, req.documentationDocument);
  return archive(req, res, 'Document', req.documentationDocument);
}));
router.post(`${documents}/:documentId/restore`, permit(`${documentPermission}.archive`), locked((req, res) => {
  requireActive(req.documentationCollection);
  return restore(req, res, 'Document', req.documentationDocument);
}));

router.get(documentPreview, permit(`${documentPermission}.preview`), locked(async (req, res) => {
  res.json(await revisions.documentPreview(req.documentationDocument, canUsePermission(req, documentHistoryPermission)));
}));
router.post(`${documentPreview}/review`, permit(publishPermission), locked(async (req, res) => {
  requireActive(req.documentationCollection, req.documentationDocument);
  res.json(await revisions.review(req.documentationDocument, req.user._id));
}));
router.post(`${documentPreview}/publish`, permit(publishPermission), locked(async (req, res) => {
  const document = req.documentationDocument;
  requireActive(req.documentationCollection, document);
  const { token, revisionNote } = req.body ?? {};
  const result = await revisions.publish(document, req.user._id, token, revisionNote);
  if (!result.alreadyPublished) {
    await audit(req, 'Revision', 'create', null, { publishedRevisionId: document.publishedRevisionId }, 201, {
      resourceId: result.revision.id,
      resourceIds: [document._id, ...result.changes.map((change) => change.sectionId)],
      after: { publishedRevisionId: result.revision.id, revisionNumber: result.revision.number },
      message: `Published documentation ${result.revision.label}.`,
    });
  }
  res.status(result.alreadyPublished ? 200 : 201).json(result.revision);
}));
router.get(`${documentPreview}/images/:sectionId/:imageId`,
  permit(`${documentPermission}.preview`), handle((req, res) => serveImage(req, res, false)));
router.get(`${documentPreview}/revisions/:revisionId`, permit(`${documentPermission}.preview`),
  handle((req, res) => historicalPreview(req, res, documentHistoryPermission)));
router.get(`${documentPreview}/revisions/:revisionId/images/:imageSectionId/:imageId`, permit(`${documentPermission}.preview`),
  handle((req, res) => historicalImage(req, res, documentHistoryPermission)));
router.post(`${documentPreview}/revisions/:revisionId/restore`, permit(documentHistoryPermission),
  permit(`${documentPermission}.edit`), permit(`${sectionPermission}.edit`), locked(async (req, res) => {
    await replaceDocumentDraft(req, res, documentHistoryPermission);
  }));
router.post(`${documentPreview}/discard`, permit(`${documentPermission}.preview`),
  permit(`${documentPermission}.edit`), permit(`${sectionPermission}.edit`), locked(async (req, res) => {
    await replaceDocumentDraft(req, res);
  }));

router.use(sections, permit(sectionPermission), handle((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    requireActive(req.documentationCollection, req.documentationDocument);
  }
  next();
}));

function receiveWord(req, res, next) {
  wordUpload(req, res, (error) => {
    if (error?.code === 'LIMIT_FILE_SIZE' || req.file?.size > WORD_UPLOAD_LIMIT) {
      return res.status(413).json({ message: 'Word files must be 10 MiB or smaller.' });
    }
    if (error || !req.file || !/\.docx$/i.test(req.file.originalname)) {
      return res.status(400).json({ message: 'Select one .docx file.' });
    }
    next();
  });
}

function wordHeadingOverrides(req) {
  let overrides;
  try { overrides = JSON.parse(req.body?.headingOverrides ?? '{}'); }
  catch { fail(400, 'Invalid Word outline edits.'); }
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) fail(400, 'Invalid Word outline edits.');
  const entries = Object.entries(overrides);
  if (entries.length > 500 || entries.some(([index, level]) => !/^(0|[1-9]\d{0,5})$/.test(index)
    || !Number.isInteger(level) || level < 0 || level > 6)) fail(400, 'Invalid Word outline edits.');
  return overrides;
}

router.post(`${sections}/word-preview`, permit(`${sectionPermission}.add`), receiveWord, handle(async (req, res) => {
  res.json(await convertWordDocument(req.file.buffer, req.documentationDocument.title, false, wordHeadingOverrides(req)));
}));

router.post(`${sections}/word-import`, permit(`${sectionPermission}.add`), receiveWord, locked(async (req, res) => {
  requireActive(req.documentationCollection, req.documentationDocument);
  const { importId } = req.query;
  if (typeof importId !== 'string' || !/^[0-9a-f-]{36}$/i.test(importId)) fail(400, 'A valid Word import ID is required.');
  const documentId = req.documentationDocument.id;
  const overrides = wordHeadingOverrides(req);
  const { sections: proposed, images, warnings } = await convertWordDocument(req.file.buffer, req.documentationDocument.title, true, overrides);
  if (proposed.length > 500) fail(400, 'A Word import can contain up to 500 sections.');
  const fingerprint = createHash('sha256').update(documentId).update(importId).update(req.file.buffer).update(JSON.stringify(overrides)).digest('hex');
  let rootOrder = await nextSectionOrder(documentId, null);
  const parents = [];
  const records = proposed.map((row, index) => {
    const _id = new Types.ObjectId(createHash('sha256').update(`${fingerprint}:${index}`).digest('hex').slice(0, 24));
    const parentSectionId = parents[row.depth - 1] ?? null;
    parents[row.depth] = _id;
    return {
      _id, documentId, parentSectionId, title: row.title,
      sortOrder: parentSectionId ? Number(row.number.split('.').at(-1)) - 1 : rootOrder++,
      bodyJson: row.bodyJson.content.length ? row.bodyJson : { type: 'doc', content: [{ type: 'paragraph' }] },
    };
  });
  const ids = records.map((record) => record._id);
  const existing = await Section.countDocuments({ documentId, _id: { $in: ids } });
  if (existing === ids.length) return res.json({ firstSectionId: ids[0], count: ids.length, warnings });
  if (existing) fail(409, 'This import was partially saved. Review the draft before importing again.');

  const uploaded = [];
  let inserting = false;
  try {
    for (const record of records) {
      const pending = [...record.bodyJson.content];
      while (pending.length) {
        const node = pending.pop();
        if (node.type === 'wordImage') {
          const imageId = await uploadDocumentationImage(images[node.attrs.index], record._id, req.user._id);
          uploaded.push(imageId);
          node.type = 'documentationImage';
          node.attrs = { imageId, alt: node.attrs.alt };
        }
        if (node.content) pending.push(...node.content);
      }
      await new Section(record).validate();
    }
    inserting = true;
    await Section.insertMany(records, { ordered: true });
  } catch (error) {
    if (inserting) await Section.deleteMany({ documentId, _id: { $in: ids } });
    await Promise.allSettled(uploaded.map((imageId) => deleteDocumentationImage(imageId)));
    throw error;
  }
  await audit(req, 'Section', 'create', null, undefined, 201, {
    resourceId: ids[0], resourceIds: ids, message: `Imported ${ids.length} sections from Word.`,
  });
  res.status(201).json({ firstSectionId: ids[0], count: ids.length, warnings });
}));

router.post(`${sections}/:sectionId/images`, permit(`${sectionPermission}.edit`),
  handle(async (req, res, next) => {
    await draftSection(req.documentationDocument, req.params.sectionId, true);
    next();
  }),
  parseImage,
  handle(async (req, res) => {
    if (!req.file?.buffer.length) fail(400, 'Select an image to upload.');
    const { sectionId } = req.params;
    const imageId = await uploadDocumentationImage(req.file.buffer, sectionId, req.user._id);
    await audit(req, 'Image', 'create', null, undefined, 201, {
      resourceId: imageId, resourceStore: 'external', after: { sectionId, imageId },
      message: 'Documentation image uploaded.',
    });
    res.status(201).json({ imageId });
  }));

async function serveImage(req, res, allowPending) {
  const section = await draftSection(req.documentationDocument, req.params.sectionId, !allowPending);
  const { imageId } = req.params;
  if (!imageIds(section.bodyJson).has(imageId) &&
    (!allowPending || !await isPendingImageFor(imageId, section._id, req.user._id))) {
    fail(404, 'Documentation image not found.');
  }
  await serveBlob(imageId, res);
}

async function serveBlob(imageId, res) {
  const image = await downloadDocumentationImage(imageId);
  if (!image?.readableStreamBody) fail(404, 'Documentation image not found.');
  res.set({ 'Content-Type': CONTENT_TYPE, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  try {
    await pipeline(image.readableStreamBody, res);
  } catch (error) {
    if (!res.destroyed) throw error;
  }
}

async function publishedRevision(req, historyPermission) {
  const { revisionId } = req.params;
  const document = req.documentationDocument;
  const previous = revisionId !== String(document.publishedRevisionId);
  if (previous) assertPermission(req, historyPermission);
  const chain = await revisions.publishedChain(document, previous);
  const revision = chain.find((item) => String(item._id) === revisionId);
  if (!revision) fail(404, 'Published revision not found.');
  return revision;
}

async function restoreSource(req, historyPermission) {
  if (req.body?.confirmed !== true) fail(400, 'Confirm that the current draft can be replaced.');
  const revision = await publishedRevision(req, historyPermission);
  if (String(revision._id) === String(req.documentationDocument.publishedRevisionId)) {
    fail(400, 'Choose a previous revision to restore.');
  }
  return revision;
}

async function discardSource(req) {
  if (req.body?.confirmed !== true) fail(400, 'Confirm that the draft changes can be discarded.');
  const document = req.documentationDocument;
  if (!document.publishedRevisionId) fail(409, 'Publish a live version before discarding draft changes.');
  if (req.body.liveRevisionId !== String(document.publishedRevisionId)) {
    fail(409, 'The live version changed. Reopen the preview before discarding.');
  }
  return findRecord(Revision, { _id: document.publishedRevisionId, documentId: document._id });
}

async function replaceDocumentDraft(req, res, historyPermission) {
  const current = req.documentationDocument;
  requireActive(req.documentationCollection, current);
  const revision = historyPermission ? await restoreSource(req, historyPermission) : await discardSource(req);
  const restored = await revisions.restoreDocument(current, revision, req.user._id);
  const document = await findRecord(Document, { _id: current._id });
  await logDraftRestore(req, document, restored);
  res.json({ label: restored.label });
}

async function replaceSectionDraft(req, res, historyPermission) {
  const current = req.documentationDocument;
  requireActive(req.documentationCollection, current);
  const source = historyPermission ? await restoreSource(req, historyPermission) : await discardSource(req);
  const section = await draftSection(current, req.params.sectionId, true);
  const before = auditState(section);
  await revisions.restoreSection(section, source);
  await audit(req, 'Section', 'update', section, before, 200, {
    message: historyPermission ? 'Section draft restored from a previous version.' : 'Section draft changes discarded.',
    after: { ...auditState(section), sourceRevisionId: source._id },
  });
  res.json(section);
}

async function historicalPreview(req, res, historyPermission, sectionId) {
  const revision = await publishedRevision(req, historyPermission);
  const rows = await revisions.revisionSections(revision._id);
  const selected = sectionId ? revisions.sectionBranch(rows, sectionId) : rows;
  if (sectionId && !selected.length) fail(404, 'This section does not exist in the selected revision.');
  const metadata = !sectionId && revision.changes === undefined
    ? await Revision.findOne({ _id: revision._id, documentId: req.documentationDocument._id }).select('changes').lean()
    : revision;
  res.json({
    title: revision.title, sections: sectionId ? revisions.previewRows(selected)
      : await revisions.previewPublishedDocumentRows(req.documentationDocument, revision, selected),
    ...(!sectionId ? { changes: metadata?.changes ?? [], titleChanged: revision.titleChanged } : {}),
  });
}

async function historicalImage(req, res, historyPermission, rootSectionId) {
  const revision = await publishedRevision(req, historyPermission);
  const { imageSectionId, imageId } = req.params;
  const manifest = await RevisionSection.findOne({ revisionId: revision._id, sectionId: imageSectionId }).lean();
  const [row] = manifest ? await revisions.hydrateRevisionSections([manifest]) : [];
  if (!row || !imageIds(row.bodyJson).has(imageId)) fail(404, 'Documentation image not found.');
  if (rootSectionId && rootSectionId !== imageSectionId) {
    let parentId = row.parentSectionId;
    const visited = new Set();
    while (parentId && String(parentId) !== rootSectionId) {
      const key = String(parentId);
      if (visited.has(key)) fail(404, 'Documentation image not found.');
      visited.add(key);
      const parent = await RevisionSection.findOne({ revisionId: revision._id, sectionId: parentId })
        .select('parentSectionId').lean();
      parentId = parent?.parentSectionId;
    }
    if (!parentId) fail(404, 'Documentation image not found.');
  }
  await serveBlob(imageId, res);
}

router.get(`${sections}/:sectionId/images/:imageId`, handle((req, res) => serveImage(req, res, true)));

async function listSections(req, res) {
  const records = await Section.find({
    documentId: req.documentationDocument.id,
  }).sort({ sortOrder: 1, _id: 1 }).lean();
  const byParent = new Map();
  for (const section of records) {
    const key = section.parentSectionId?.toString() ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(section);
  }
  for (const siblings of byParent.values()) {
    activeFirst(siblings);
  }

  // Keep archived sections in the draft outline, including their descendants.
  const visible = [];
  const pending = [...(byParent.get(null) ?? [])].reverse();
  while (pending.length) {
    const section = pending.pop();
    visible.push(section);
    const children = byParent.get(section._id.toString()) ?? [];
    for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
  }
  res.json(await revisions.flagSectionDrafts(req.documentationDocument, visible));
}

router.get(sections, locked((req, res) => listSections(req, res)));

router.post(sections, permit(`${sectionPermission}.add`), locked(async (req, res) => {
  requireActive(req.documentationCollection, req.documentationDocument);
  const { parentSectionId, copyFromSectionId, ...fields } = editable(req.body, [...sectionCreateFields, 'parentSectionId', 'copyFromSectionId']);
  if (hasVisibilityFields(fields)) assertPermission(req, sectionVisibility);
  if (Object.hasOwn(fields, 'applicablePageLink')) assertPermission(req, sectionLink);
  validateVisibility(fields);
  const documentId = req.documentationDocument.id;
  if (parentSectionId != null) {
    if (!isObjectIdOrHexString(parentSectionId)) fail(400, 'Invalid parent section ID.');
    await draftSection(req.documentationDocument, parentSectionId, true);
  }
  await validateSectionVisibility(fields, req.documentationCollection, req.documentationDocument, parentSectionId);
  if (copyFromSectionId != null) {
    if (!isObjectIdOrHexString(copyFromSectionId)) fail(400, 'Invalid source section ID.');
    const source = await activeRecord(Section, { _id: copyFromSectionId });
    const sourceDocument = await activeRecord(Document, { _id: source.documentId });
    if (sourceDocument.pendingDraftRestore) fail(409, 'The source document draft is being restored.');
    await activeRecord(Collection, { _id: sourceDocument.collectionId });
    const draft = await draftSection(sourceDocument, copyFromSectionId, true);
    fields.title = draft.title;
    fields.bodyJson = draft.bodyJson;
  } else if (imageIds(fields.bodyJson).size) {
    fail(400, 'Upload images after creating a section or copy them from a section you can see.');
  }
  const section = await Section.create({
    ...fields, documentId, parentSectionId,
    sortOrder: await nextSectionOrder(documentId, parentSectionId ?? null),
  });
  await audit(req, 'Section', 'create', section, undefined, 201, copyFromSectionId ? { message: 'Documentation section copied.' } : undefined);
  res.status(201).json(section);
}));

router.patch(`${sections}/order`, permit(`${sectionPermission}.edit`), locked(async (req, res) => {
  requireActive(req.documentationCollection, req.documentationDocument);
  const { sectionId, targetId } = req.body ?? {};
  if (!isObjectIdOrHexString(sectionId) || !isObjectIdOrHexString(targetId)) {
    fail(400, 'Invalid section ID.');
  }
  const documentId = req.documentationDocument.id;
  const section = await draftSection(req.documentationDocument, sectionId, true);
  const siblings = await Section.find({ documentId, parentSectionId: section.parentSectionId, archivedAt: null })
    .sort({ sortOrder: 1, _id: 1 }).lean();
  const from = siblings.findIndex((item) => String(item._id) === sectionId);
  const to = siblings.findIndex((item) => String(item._id) === targetId);
  if (from < 0 || to < 0) fail(400, 'Choose an active section under the same parent.');
  if (from !== to) {
    const reordered = [...siblings];
    reordered.splice(to, 0, reordered.splice(from, 1)[0]);
    const writes = reordered.flatMap((item, index) => item === siblings[index] ? [] : [{
      updateOne: {
        filter: { _id: item._id, archivedAt: null },
        update: { $set: { sortOrder: siblings[index].sortOrder }, $inc: { __v: 1 } },
      },
    }]);
    await Section.bulkWrite(writes);
    const order = reordered.map((item) => String(item._id));
    await audit(req, 'Section', 'update', null, { order: siblings.map((item) => String(item._id)) }, 204, {
      resourceId: req.documentationDocument._id, resourceIds: order,
      after: { order }, message: 'Section order updated.',
    });
  }
  res.sendStatus(204);
}));

router.get(`${sections}/:sectionId`, locked(async (req, res) => {
  res.json(await draftSection(req.documentationDocument, req.params.sectionId));
}));

router.head(sectionPreview, permit(`${sectionPermission}.preview`), handle(async (req, res) => {
  await draftSection(req.documentationDocument, req.params.sectionId);
  res.sendStatus(204);
}));
router.get(sectionPreview, permit(`${sectionPermission}.preview`), locked(async (req, res) => {
  await draftSection(req.documentationDocument, req.params.sectionId);
  res.json(await revisions.sectionVersions(req.documentationDocument, req.params.sectionId, canUsePermission(req, sectionHistoryPermission)));
}));
router.get(`${sectionPreview}/revisions/:revisionId`, permit(`${sectionPermission}.preview`),
  handle((req, res) => historicalPreview(req, res, sectionHistoryPermission, req.params.sectionId)));
router.get(`${sectionPreview}/revisions/:revisionId/images/:imageSectionId/:imageId`, permit(`${sectionPermission}.preview`),
  handle((req, res) => historicalImage(req, res, sectionHistoryPermission, req.params.sectionId)));
router.post(`${sectionPreview}/revisions/:revisionId/restore`, permit(sectionHistoryPermission),
  permit(`${sectionPermission}.edit`), locked(async (req, res) => {
    await replaceSectionDraft(req, res, sectionHistoryPermission);
  }));
router.post(`${sectionPreview}/discard`, permit(`${sectionPermission}.preview`),
  permit(`${sectionPermission}.edit`), locked(async (req, res) => {
    await replaceSectionDraft(req, res);
  }));

router.patch(`${sections}/:sectionId`, permit(`${sectionPermission}.edit`), locked(async (req, res) => {
  requireActive(req.documentationCollection, req.documentationDocument);
  const section = await draftSection(req.documentationDocument, req.params.sectionId, true);
  const fields = editable(req.body, sectionFields);
  if (hasVisibilityFields(fields)) assertPermission(req, sectionVisibility);
  if (Object.hasOwn(fields, 'applicablePageLink')) assertPermission(req, sectionLink);
  validateVisibility(fields, section);
  await validateSectionVisibility(fields, req.documentationCollection, req.documentationDocument, section.parentSectionId, section);
  await validateStationRestriction(fields, req.documentationDocument, section);
  if (Object.hasOwn(fields, 'bodyJson')) {
    const existing = imageIds(section.bodyJson);
    for (const id of imageIds(fields.bodyJson)) {
      if (!existing.has(id) && !await isPendingImageFor(id, section._id, req.user._id)) {
        fail(400, 'An image is unavailable for this section.');
      }
    }
  }
  const before = auditState(section);
  section.set(fields);
  await section.save();
  await audit(req, 'Section', 'update', section, before, 200);
  res.json(section);
}));

router.delete(`${sections}/:sectionId`, permit(`${sectionPermission}.archive`), locked(async (req, res) => {
  requireActive(req.documentationCollection, req.documentationDocument);
  const documentId = req.documentationDocument.id;
  const section = await draftSection(req.documentationDocument, req.params.sectionId, true);
  await archive(req, res, 'Section', section, await nextSectionOrder(documentId, section.parentSectionId));
}));

router.post(`${sections}/:sectionId/restore`, permit(`${sectionPermission}.archive`), locked(async (req, res) => {
  requireActive(req.documentationCollection, req.documentationDocument);
  const documentId = req.documentationDocument.id;
  const section = await draftSection(req.documentationDocument, req.params.sectionId);
  if (section.parentSectionId) await draftSection(req.documentationDocument, section.parentSectionId, true);
  const nextOrder = section.archivedAt ? await nextSectionOrder(documentId, section.parentSectionId) : undefined;
  await restore(req, res, 'Section', section, nextOrder);
}));

module.exports = router;
