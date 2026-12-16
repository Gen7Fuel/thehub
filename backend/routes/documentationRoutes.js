const express = require('express');
const { isObjectIdOrHexString } = require('mongoose');
const Collection = require('../models/documentation/DocumentationCollection');
const Document = require('../models/documentation/DocumentationDocument');
const Section = require('../models/documentation/DocumentationSection');
const { hasEffectiveAccess } = require('../middleware/authMiddleware');
const { getPermissionMap } = require('../utils/permissionStore');

const router = express.Router();
const collections = '/collections';
const documents = '/collections/:collectionId/documents';
const sections = '/collections/:collectionId/documents/:documentId/sections';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function handle(action) {
  return (req, res, next) => Promise.resolve()
    .then(() => action(req, res, next))
    .catch((error) => {
      if (error.status) return res.status(error.status).json({ message: error.message });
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
router.use((req, res, next) => {
  const permission = getPermissionMap().get('docManager');
  if (!req.user || permission == null || !hasEffectiveAccess(req.user, req.user.role, permission)) {
    return res.status(403).json({ message: 'Doc Manager access required.' });
  }
  next();
});

for (const name of ['collectionId', 'documentId', 'sectionId']) {
  router.param(name, (req, res, next, id) => {
    if (!isObjectIdOrHexString(id)) return res.status(400).json({ message: 'Invalid documentation ID.' });
    next();
  });
}

async function activeRecord(Model, filter) {
  const record = await Model.findOne({ ...filter, archivedAt: null });
  if (!record) fail(404, 'Documentation record not found.');
  return record;
}

function loadCollection(req, res, next) {
  return activeRecord(Collection, { _id: req.params.collectionId }).then((collection) => {
    req.documentationCollection = collection;
    next();
  });
}

function loadDocument(req, res, next) {
  return activeRecord(Document, {
    _id: req.params.documentId,
    collectionId: req.documentationCollection.id,
  }).then((document) => {
    req.documentationDocument = document;
    next();
  });
}

async function activeSection(documentId, sectionId) {
  const section = await activeRecord(Section, { _id: sectionId, documentId });
  let parentId = section.parentSectionId;
  while (parentId) {
    const parent = await activeRecord(Section, { _id: parentId, documentId });
    parentId = parent.parentSectionId;
  }
  return section;
}

function editable(body, fields) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Expected a JSON object.');
  const entries = Object.entries(body);
  if (!entries.length || entries.some(([key]) => !fields.includes(key))) {
    fail(400, 'Supply at least one editable field and omit system-managed fields.');
  }
  const values = { ...body };
  if (values.audienceRestriction === null) values.audienceRestriction = undefined;
  return values;
}

async function update(record, req, res, fields) {
  record.set(editable(req.body, fields));
  res.json(await record.save());
}

async function archive(record, res) {
  record.archivedAt = new Date();
  await record.save();
  res.sendStatus(204);
}

const collectionFields = ['name', 'slug', 'defaultAudience'];
const documentFields = ['title', 'slug', 'audienceRestriction'];
const sectionFields = ['title', 'sortOrder', 'bodyJson', 'audienceRestriction'];

router.get(collections, handle(async (req, res) => {
  res.json(await Collection.find({ archivedAt: null }).sort({ name: 1, _id: 1 }).lean());
}));

router.post(collections, handle(async (req, res) => {
  res.status(201).json(await Collection.create(editable(req.body, collectionFields)));
}));

router.use(`${collections}/:collectionId`, handle(loadCollection));
router.get(`${collections}/:collectionId`, (req, res) => res.json(req.documentationCollection));
router.patch(`${collections}/:collectionId`, handle((req, res) => update(req.documentationCollection, req, res, collectionFields)));
router.delete(`${collections}/:collectionId`, handle((req, res) => archive(req.documentationCollection, res)));

router.get(documents, handle(async (req, res) => {
  res.json(await Document.find({
    collectionId: req.documentationCollection.id,
    archivedAt: null,
  }).sort({ title: 1, _id: 1 }).lean());
}));

router.post(documents, handle(async (req, res) => {
  res.status(201).json(await Document.create({
    ...editable(req.body, documentFields),
    collectionId: req.documentationCollection.id,
  }));
}));

router.use(`${documents}/:documentId`, handle(loadDocument));
router.get(`${documents}/:documentId`, (req, res) => res.json(req.documentationDocument));
router.patch(`${documents}/:documentId`, handle((req, res) => update(req.documentationDocument, req, res, documentFields)));
router.delete(`${documents}/:documentId`, handle((req, res) => archive(req.documentationDocument, res)));

router.get(sections, handle(async (req, res) => {
  const records = await Section.find({
    documentId: req.documentationDocument.id,
    archivedAt: null,
  }).sort({ sortOrder: 1, _id: 1 }).lean();
  const byParent = new Map();
  for (const section of records) {
    const key = section.parentSectionId?.toString() ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(section);
  }

  // Only return branches reachable from an active root.
  const visible = [];
  const pending = [...(byParent.get(null) ?? [])].reverse();
  while (pending.length) {
    const section = pending.pop();
    visible.push(section);
    const children = byParent.get(section._id.toString()) ?? [];
    for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
  }
  res.json(visible);
}));

router.post(sections, handle(async (req, res) => {
  const { parentSectionId, ...fields } = editable(req.body, [...sectionFields, 'parentSectionId']);
  const documentId = req.documentationDocument.id;
  if (parentSectionId != null) {
    if (!isObjectIdOrHexString(parentSectionId)) fail(400, 'Invalid parent section ID.');
    await activeSection(documentId, parentSectionId);
  }
  res.status(201).json(await Section.create({ ...fields, documentId, parentSectionId }));
}));

router.get(`${sections}/:sectionId`, handle(async (req, res) => {
  res.json(await activeSection(req.documentationDocument.id, req.params.sectionId));
}));

router.patch(`${sections}/:sectionId`, handle(async (req, res) => {
  const section = await activeSection(req.documentationDocument.id, req.params.sectionId);
  await update(section, req, res, sectionFields);
}));

router.delete(`${sections}/:sectionId`, handle(async (req, res) => {
  await archive(await activeSection(req.documentationDocument.id, req.params.sectionId), res);
}));

module.exports = router;
