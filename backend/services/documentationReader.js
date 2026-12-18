const { isObjectIdOrHexString } = require('mongoose');
const Collection = require('../models/documentation/DocumentationCollection');
const Document = require('../models/documentation/DocumentationDocument');
const Section = require('../models/documentation/DocumentationSection');
const RevisionSection = require('../models/documentation/DocumentationRevisionSection');
const Location = require('../models/Location');
const { documentationAccess } = require('./documentationAccess');
const { publishedChain, hydrateRevisionSections } = require('./documentationRevisions');

const day = 24 * 60 * 60 * 1000;
const policyFields = 'title collectionId publishedRevisionId archivedAt applicablePageLink visibilityMode permissionIds permissionPaths audienceRestriction stationIds';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function pageParts(url) {
  const pathname = url.pathname.replace(/\/+$/, '');
  return pathname ? pathname.slice(1).split('/') : [];
}

function parsePageLink(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pageContext(value) {
  const url = parsePageLink(value);
  if (!url) fail(400, 'A valid page URL is required.');
  const defaultPort = !url.port ? (url.protocol === 'https:' ? '(?::443)?' : '(?::80)?') : '';
  return {
    origin: url.origin,
    parts: pageParts(url),
    candidateLink: new RegExp('^' + escapeRegex(url.origin) + defaultPort + '(?:[/?#]|$)', 'i'),
  };
}

function linkParts(value, page) {
  const link = parsePageLink(value);
  return link?.origin === page.origin ? pageParts(link) : null;
}

function matchesPrefix(pattern, path) {
  return pattern.every((part, index) => {
    if (index >= path.length) return false;
    if (part === '$id') return isObjectIdOrHexString(path[index]);
    return part === path[index] || (part.startsWith('$') && part.length > 1);
  });
}

function matchScore(link, page) {
  if (!link || (!link.length && page.parts.length) || !matchesPrefix(link, page.parts)) return 0;
  return (link.length + 1) * 10 + link.reduce((score, part, index) => score + (part === page.parts[index] ? 2 ** (-index) : 0), 0);
}

function isRelated(link, page) {
  if (!link) return false;
  if (matchScore(link, page)) return true;
  return page.parts.length > 0 && link.length > page.parts.length && matchesPrefix(link.slice(0, page.parts.length), page.parts);
}

const activeStores = { type: 'store', active: { $ne: false }, isActive: { $ne: false }, archivedAt: null };

function userSiteAccess(user, name) {
  const value = user.site_access instanceof Map ? user.site_access.get(name) : user.site_access?.[name];
  return value === true || (value === undefined && name === user.stationName);
}

async function accessibleLocations(user) {
  const locations = await Location.find(activeStores).select('stationName site').lean();
  return locations.filter((item) => userSiteAccess(user, item.stationName)
    || (item.site && item.site !== item.stationName && userSiteAccess(user, item.site)));
}


async function stationContext(user, site) {
  if (site !== undefined && (typeof site !== 'string' || site.length > 200)) fail(400, 'Invalid station.');
  const accessible = await accessibleLocations(user);
  if (!site) return new Set(accessible.map((item) => String(item._id)));
  const selected = accessible.find((item) => item.stationName === site || item.site === site);
  return new Set(selected ? [String(selected._id)] : []);
}

function scopeStations(parent, stationIds, accessible) {
  if (!stationIds?.length) return parent;
  return new Set(stationIds.map(String).filter((id) => (parent ?? accessible).has(id)));
}

async function badgesFor(chain, visible, now) {
  if (!visible.length || !chain.length || +chain[0].publishedAt <= now - day) return new Map();
  const rows = await RevisionSection.find({
    revisionId: { $in: chain.map((item) => item._id) }, sectionId: { $in: visible.map((item) => item._id) },
  }).select('revisionId sectionId contentHash').lean();
  const indexes = new Map([...chain].reverse().map((item, index) => [String(item._id), index]));
  const dates = new Map(chain.map((item) => [String(item._id), +item.publishedAt]));
  rows.sort((a, b) => indexes.get(String(a.revisionId)) - indexes.get(String(b.revisionId)));
  const seen = new Map();
  const badges = new Map();
  for (const row of rows) {
    const id = String(row.sectionId);
    if (seen.get(id) === row.contentHash) continue;
    const badge = seen.has(id) ? 'Updated' : 'New';
    seen.set(id, row.contentHash);
    const publishedAt = dates.get(String(row.revisionId));
    if (publishedAt > now - day) badges.set(id, { badge, publishedAt });
  }
  return badges;
}

async function resolvePublishedGuides(user, url, site, documentId, includeBadges = true) {
  const page = pageContext(url);
  if (!user) fail(401, 'Sign-in is required.');
  if (documentId && !isObjectIdOrHexString(documentId)) fail(400, 'Invalid document ID.');
  const linkedSections = documentId ? [] : await Section.find({ applicablePageLink: page.candidateLink })
    .select('documentId applicablePageLink').lean();
  const linked = new Set(linkedSections.filter((section) => matchScore(linkParts(section.applicablePageLink, page), page))
    .map((section) => String(section.documentId)));
  const [accessible, candidates] = await Promise.all([
    stationContext(user, site),
    Document.find({
      visibilityMode: 'hubPermissions', archivedAt: null, publishedRevisionId: { $ne: null },
      ...(documentId ? { _id: documentId } : { $or: [{ applicablePageLink: page.candidateLink }, { _id: { $in: [...linked] } }] }),
    }).select(policyFields).lean(),
  ]);
  const documents = candidates.filter((document) => documentId || linked.has(String(document._id))
    || matchScore(linkParts(document.applicablePageLink, page), page));
  if (!documents.length) return [];
  const now = Date.now();
  const access = documentationAccess(user);
  const collections = await Collection.find({ _id: { $in: documents.map((item) => item.collectionId) }, archivedAt: null })
    .select('defaultAudience').lean();
  const byCollection = new Map(collections.map((item) => [String(item._id), item]));
  const guides = (await Promise.all(documents.map(async (document) => {
    const collection = byCollection.get(String(document.collectionId));
    const stationScope = scopeStations(undefined, document.stationIds, accessible);
    if (!collection || !access.document(collection, document) || stationScope?.size === 0) return null;
    const [liveRows, currentRows, chain] = await Promise.all([
      RevisionSection.find({ revisionId: document.publishedRevisionId }).select('-bodyJson -audience').sort({ position: 1 }).lean(),
      Section.find({ documentId: document._id }).select('applicablePageLink permissionIds permissionPaths audienceRestriction stationIds').lean(),
      publishedChain(document, includeBadges),
    ]);
    if (!chain.length) return null;
    const current = new Map(currentRows.map((row) => [String(row._id), row]));
    const visible = [];
    const approved = new Map();
    const counters = new Map();
    const rootLink = linkParts(document.applicablePageLink, page);
    let score = matchScore(rootLink, page);
    let startSectionId = null;
    for (const row of liveRows) {
      const id = String(row.sectionId);
      const parentId = row.parentSectionId ? String(row.parentSectionId) : null;
      const parent = parentId ? approved.get(parentId) : { ancestors: [document], stations: stationScope, link: rootLink, number: '' };
      const rule = current.get(id);
      if (!parent || !rule || !access.section(document, rule, parent.ancestors)) continue;
      const stations = scopeStations(parent.stations, rule.stationIds, accessible);
      if (stations?.size === 0) continue;
      const ownLink = linkParts(rule.applicablePageLink, page);
      const effectiveLink = rule.applicablePageLink ? ownLink : parent.link;
      const sectionScore = matchScore(ownLink, page);
      if (sectionScore > score) {
        score = sectionScore;
        startSectionId = id;
      }
      const index = (counters.get(parentId) ?? 0) + 1;
      counters.set(parentId, index);
      const number = parent.number ? `${parent.number}.${index}` : String(index);
      approved.set(id, { ancestors: [...parent.ancestors, rule], stations, link: effectiveLink, number });
      visible.push({ _id: id, parentSectionId: parentId, number, row,
        relevant: isRelated(effectiveLink, page) });
    }
    if (!score || !visible.length) return null;
    const badges = includeBadges ? await badgesFor(chain, visible, now) : new Map();
    let titlePublishedAt = 0;
    if (chain.length > 1) {
      const lastTitleChange = chain.find((version, index) => chain[index + 1] && version.title !== chain[index + 1].title);
      if (lastTitleChange && +lastTitleChange.publishedAt > now - day) {
        titlePublishedAt = +lastTitleChange.publishedAt;
      }
    }
    const latestUpdateAt = visible.reduce((latest, section) => (
      section.relevant ? Math.max(latest, badges.get(section._id)?.publishedAt ?? 0) : latest
    ), titlePublishedAt);
    return {
      id: String(document._id), title: chain[0].title, score, startSectionId,
      hasUpdates: latestUpdateAt > 0, latestUpdateAt,
      titleUpdated: titlePublishedAt > 0, sections: visible.map((section) => ({ ...section, badge: badges.get(section._id)?.badge })),
      revisionId: chain[0]._id,
    };
  }))).filter(Boolean);
  return guides.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

async function guidePaper(guide) {
  const rows = await RevisionSection.find({
    revisionId: guide.revisionId, sectionId: { $in: guide.sections.map((item) => item._id) },
  }).lean();
  const sections = new Map((await hydrateRevisionSections(rows)).map((row) => [String(row.sectionId), row]));
  return {
    id: guide.id, title: guide.title, startSectionId: guide.startSectionId, titleUpdated: guide.titleUpdated,
    sections: guide.sections.flatMap(({ _id, parentSectionId, number, badge }) => {
      const row = sections.get(_id);
      return row ? [{ _id, parentSectionId, number, badge, title: row.title, bodyJson: row.bodyJson }] : [];
    }),
  };
}

module.exports = { resolvePublishedGuides, guidePaper };
