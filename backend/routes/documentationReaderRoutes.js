const express = require('express');
const { pipeline } = require('node:stream/promises');
const { resolvePublishedGuides, libraryCatalog, libraryActivity, libraryGuide, guidePaper } = require('../services/documentationReader');
const { downloadDocumentationImage, CONTENT_TYPE } = require('../services/documentationImages');
const { documentationPdf } = require('../services/documentationPdf');
const { hasEffectiveAccess } = require('../middleware/authMiddleware');
const { getPermissionMap } = require('../utils/permissionStore');

const router = express.Router();
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

function handle(action) {
  return (req, res) => Promise.resolve().then(() => action(req, res)).catch((error) => {
    if (res.headersSent || res.destroyed) return;
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error('Published documentation reader failed:', error);
    res.status(500).json({ message: 'Published documentation could not be loaded.' });
  });
}

const resolve = (req, options) => resolvePublishedGuides(req.user, req.query.url, options);

function permit(path) {
  return (req, res, next) => {
    const permission = getPermissionMap().get(path);
    if (!req.user || permission == null || !hasEffectiveAccess(req.user, req.user.role, permission)) {
      return res.status(403).json({ message: 'Doc Reader access is required for this action.' });
    }
    next();
  };
}

router.use('/library', permit('docReader'));
router.get('/library', handle(async (req, res) => {
  res.json(await libraryCatalog(req.user));
}));
router.get('/library/activity', handle(async (req, res) => {
  res.json(await libraryActivity(req.user));
}));
router.get('/library/:documentId', handle(async (req, res) => {
  const guide = await libraryGuide(req.user, req.params.documentId, true);
  if (!guide) return res.status(404).json({ message: 'Published document not found.' });
  res.json(await guidePaper(guide));
}));
router.get('/library/:documentId/pdf', permit('docReader.downloadDoc'), handle(async (req, res) => {
  const downloadedAt = new Date();
  const guide = await libraryGuide(req.user, req.params.documentId);
  if (!guide) return res.status(404).json({ message: 'Published document not found.' });
  const file = await documentationPdf(await guidePaper(guide), downloadedAt);
  const filename = guide.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120).trim() || 'Document';
  const date = downloadedAt.toLocaleDateString('sv-SE', { timeZone: 'America/Toronto' });
  res.attachment(`${filename} - ${date}.pdf`).type('application/pdf').send(file);
}));
router.get('/library/:documentId/sections/:sectionId/images/:imageId', handle(async (req, res) => {
  const guide = await libraryGuide(req.user, req.params.documentId);
  return serveImage(req, res, guide);
}));

router.get('/guides', handle(async (req, res) => {
  const guides = await resolve(req);
  res.json(guides.map(({ id, title, hasUpdates, latestUpdateAt }) => ({ id, title, hasUpdates, latestUpdateAt })));
}));
router.get('/catalog', handle(async (req, res) => {
  const guides = await resolve(req, { catalog: true, includeBadges: false });
  res.json(guides.map(({ id, title, score }) => ({ id, title, matchScore: score })));
}));
router.get('/guides/:documentId', handle(async (req, res) => {
  const [guide] = await resolve(req, { documentId: req.params.documentId });
  if (!guide) return res.status(404).json({ message: 'Published guide not found.' });
  res.json(await guidePaper(guide));
}));
router.get('/guides/:documentId/sections/:sectionId/images/:imageId', handle(async (req, res) => {
  const [guide] = await resolve(req, { documentId: req.params.documentId, includeBadges: false });
  return serveImage(req, res, guide);
}));

async function serveImage(req, res, guide) {
  const requested = guide?.sections.find((item) => item._id === req.params.sectionId);
  if (!requested) return res.status(404).json({ message: 'Published image not found.' });
  const paper = await guidePaper({ ...guide, sections: [requested] });
  const pending = [paper.sections[0]?.bodyJson];
  let referenced = false;
  while (pending.length) {
    const node = pending.pop();
    if (node?.type === 'documentationImage' && node.attrs?.imageId === req.params.imageId) {
      referenced = true;
      break;
    }
    if (Array.isArray(node?.content)) for (const child of node.content) pending.push(child);
  }
  const image = referenced && await downloadDocumentationImage(req.params.imageId);
  if (!image?.readableStreamBody) return res.status(404).json({ message: 'Published image not found.' });
  res.set({ 'Content-Type': CONTENT_TYPE, 'X-Content-Type-Options': 'nosniff' });
  await pipeline(image.readableStreamBody, res);
}

module.exports = router;
