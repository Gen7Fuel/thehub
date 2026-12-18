const express = require('express');
const { pipeline } = require('node:stream/promises');
const { resolvePublishedGuides, guidePaper } = require('../services/documentationReader');
const { downloadDocumentationImage, CONTENT_TYPE } = require('../services/documentationImages');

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

const resolve = (req, id, includeBadges) => resolvePublishedGuides(req.user, req.query.url, req.query.site, id, includeBadges);

router.get('/guides', handle(async (req, res) => {
  const guides = await resolve(req);
  res.json(guides.map(({ id, title, hasUpdates, latestUpdateAt }) => ({ id, title, hasUpdates, latestUpdateAt })));
}));
router.get('/guides/:documentId', handle(async (req, res) => {
  const [guide] = await resolve(req, req.params.documentId);
  if (!guide) return res.status(404).json({ message: 'Published guide not found.' });
  res.json(await guidePaper(guide));
}));
router.get('/guides/:documentId/sections/:sectionId/images/:imageId', handle(async (req, res) => {
  const [guide] = await resolve(req, req.params.documentId, false);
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
}));

module.exports = router;
