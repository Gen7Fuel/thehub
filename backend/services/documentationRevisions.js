const { createHash } = require('node:crypto');
const { Types } = require('mongoose');
const jwt = require('jsonwebtoken');
const Document = require('../models/documentation/DocumentationDocument');
const Section = require('../models/documentation/DocumentationSection');
const Revision = require('../models/documentation/DocumentationRevision');
const RevisionSection = require('../models/documentation/DocumentationRevisionSection');
const SectionVersion = require('../models/documentation/DocumentationSectionVersion');

const collectionWrites = new Map();
const tokenAudience = 'hub-documentation-publish';
const hash = (value) => createHash('sha256').update(JSON.stringify(value, (_, item) => (
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
    : item
))).digest('hex');

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

// Hub's Compose configuration runs a single API process against standalone MongoDB.
async function withDocumentationWrite(collectionId, run) {
  const key = String(collectionId);
  const previous = collectionWrites.get(key);
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  collectionWrites.set(key, current);
  await previous;
  try {
    return await run();
  } finally {
    if (collectionWrites.get(key) === current) collectionWrites.delete(key);
    release();
  }
}

function revisionLabel(number) {
  let letters = '';
  while (number > 0) {
    number--;
    letters = String.fromCharCode(65 + number % 26) + letters;
    number = Math.floor(number / 26);
  }
  return `VER-${letters}`;
}

function copyAudience(record) {
  const { visibilityMode, permissionIds, permissionPaths, audienceRestriction, stationIds } = record;
  return { visibilityMode, permissionIds, permissionPaths, audienceRestriction, stationIds };
}

function snapshot(document, records) {
  const byParent = new Map();
  for (const record of records) {
    if (record.archivedAt) continue;
    const parent = record.parentSectionId ? String(record.parentSectionId) : null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(record);
  }
  const sections = [];
  const byId = new Map();
  const pending = [{ parentId: null, prefix: '' }];
  while (pending.length) {
    const entry = pending.pop();
    if (entry.section) {
      sections.push(entry.section);
      byId.set(entry.section.sectionId, entry.section);
    }
    const siblings = byParent.get(entry.parentId) ?? [];
    for (let index = siblings.length - 1; index >= 0; index--) {
      const record = siblings[index];
      const number = entry.prefix ? `${entry.prefix}.${index + 1}` : String(index + 1);
      const section = {
        sectionId: String(record._id), parentSectionId: entry.parentId,
        title: record.title, bodyJson: record.bodyJson, number,
        applicablePageLink: record.applicablePageLink ?? null, audience: copyAudience(record),
        contentHash: hash([record.title, record.bodyJson]),
      };
      pending.push({ section, parentId: section.sectionId, prefix: number });
    }
  }
  const childHashes = new Map();
  for (let index = sections.length - 1; index >= 0; index--) {
    const section = sections[index];
    section.position = index;
    section.branchHash = hash([section.number, section.contentHash, childHashes.get(section.sectionId) ?? []]);
    const hashes = childHashes.get(section.parentSectionId) ?? [];
    hashes.push(section.branchHash);
    childHashes.set(section.parentSectionId, hashes);
  }
  return {
    sections, byId, title: document.title,
    contentHash: hash([document.title, sections.map(({ sectionId, parentSectionId, contentHash }) => [sectionId, parentSectionId, contentHash])]),
  };
}

function sectionChanges(previous, next) {
  const before = new Map(previous.map((section) => [String(section.sectionId), section]));
  const after = new Map(next.map((section) => [String(section.sectionId), section]));
  const parentOf = (section) => section.parentSectionId ? String(section.parentSectionId) : null;
  function relativeOrder(records, other) {
    const ranks = new Map();
    const counts = new Map();
    for (const item of records) {
      const id = String(item.sectionId);
      const parent = parentOf(item);
      if (!other.has(id) || parentOf(other.get(id)) !== parent) continue;
      const rank = counts.get(parent) ?? 0;
      ranks.set(id, rank);
      counts.set(parent, rank + 1);
    }
    return ranks;
  }
  const oldOrder = relativeOrder(previous, after);
  const newOrder = relativeOrder(next, before);
  const changes = [];
  for (const [id, current] of after) {
    const old = before.get(id);
    const kinds = [];
    if (!old) kinds.push('added');
    else {
      if (old.contentHash !== current.contentHash) kinds.push('updated');
      if (parentOf(old) !== parentOf(current) || oldOrder.get(id) !== newOrder.get(id)) kinds.push('moved');
    }
    if (kinds.length) changes.push({ sectionId: id, title: current.title, number: current.number, kinds });
  }
  for (const [id, old] of before) {
    if (!after.has(id)) changes.push({ sectionId: id, title: old.title, number: old.number, kinds: ['removed'] });
  }
  return changes;
}

async function draftSnapshot(document) {
  const records = await Section.find({ documentId: document._id, archivedAt: null }).sort({ sortOrder: 1, _id: 1 }).lean();
  return snapshot(document, records);
}

async function flagDocumentDrafts(documents) {
  const monitored = documents.filter((document) => !document.archivedAt && document.publishedRevisionId);
  const [live, sections] = monitored.length ? await Promise.all([
    Revision.find({ _id: { $in: monitored.map((document) => document.publishedRevisionId) } }).select('documentId contentHash').lean(),
    Section.find({ documentId: { $in: monitored.map((document) => document._id) }, archivedAt: null })
      .select('documentId parentSectionId sortOrder title bodyJson').sort({ sortOrder: 1, _id: 1 }).lean(),
  ]) : [[], []];
  const published = new Map(live.map((revision) => [String(revision.documentId), revision.contentHash]));
  const groups = new Map();
  for (const section of sections) {
    const id = String(section.documentId);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(section);
  }
  return documents.map((document) => {
    const id = String(document._id);
    return { ...document, hasDraft: !document.archivedAt
      && (!document.publishedRevisionId || snapshot(document, groups.get(id) ?? []).contentHash !== published.get(id)) };
  });
}

async function flagSectionDrafts(document, records) {
  const draft = snapshot(document, records);
  const rows = document.publishedRevisionId
    ? await RevisionSection.find({ revisionId: document.publishedRevisionId }).select('sectionId contentHash').lean()
    : [];
  const live = new Map(rows.map((row) => [String(row.sectionId), row.contentHash]));
  return records.map((record) => {
    const id = String(record._id);
    const active = draft.byId.get(id);
    return { ...record, hasDraft: Boolean(active && active.contentHash !== live.get(id)) };
  });
}

async function liveRevision(document) {
  if (!document.publishedRevisionId) return null;
  const revision = await Revision.findOne({ _id: document.publishedRevisionId, documentId: document._id }).lean();
  if (!revision) fail(409, 'The live revision is unavailable.');
  return revision;
}

async function hydrateRevisionSections(rows) {
  const ids = rows.flatMap((row) => row.sectionVersionId ? [row.sectionVersionId] : []);
  const versions = ids.length ? await SectionVersion.find({ _id: { $in: ids } }).lean() : [];
  const byId = new Map(versions.map((version) => [String(version._id), version]));
  return rows.map((row) => {
    if (!row.sectionVersionId) return row;
    const version = byId.get(String(row.sectionVersionId));
    if (!version || String(version.sectionId) !== String(row.sectionId) || version.contentHash !== row.contentHash) {
      fail(409, 'A published section version is unavailable.');
    }
    return { ...row, title: version.title, bodyJson: version.bodyJson };
  });
}

async function revisionSections(revisionId) {
  return hydrateRevisionSections(await RevisionSection.find({ revisionId }).sort({ position: 1 }).lean());
}

async function publishedChain(document, includePrevious) {
  const live = await liveRevision(document);
  if (!live) return [];
  if (!includePrevious || !live.previousRevisionId) return [live];
  const all = await Revision.find({ documentId: document._id, revisionNumber: { $lt: live.revisionNumber } })
    .select('-audience -changes').lean();
  const indexed = new Map(all.map((row) => [String(row._id), row]));
  const chain = [live];
  let next = indexed.get(String(live.previousRevisionId));
  while (next && next.revisionNumber < chain.at(-1).revisionNumber) {
    chain.push(next);
    next = indexed.get(String(next.previousRevisionId));
  }
  return chain;
}

function revisionSummary(revision, status, number = revision.revisionNumber) {
  return {
    id: String(revision._id), number, label: revisionLabel(number),
    status, publishedAt: revision.publishedAt, revisionNote: revision.revisionNote,
  };
}

async function sectionTimeline(chain, sectionId) {
  const order = new Map([...chain].reverse().map((revision, index) => [String(revision._id), index]));
  const records = chain.length ? await RevisionSection.find({
    revisionId: { $in: chain.map((item) => item._id) }, ...(sectionId ? { sectionId } : {}),
  }).select('revisionId sectionId sectionVersionId sectionRevisionNumber contentHash').lean() : [];
  records.sort((a, b) => order.get(String(a.revisionId)) - order.get(String(b.revisionId)));
  const latest = new Map();
  const entries = new Map();
  for (const row of records) {
    const key = String(row.sectionId);
    const previous = latest.get(key);
    const unchanged = previous?.contentHash === row.contentHash;
    const number = row.sectionRevisionNumber ?? (unchanged ? previous.number : (previous?.number ?? 0) + 1);
    const entry = {
      ...row, number,
      sectionVersionId: row.sectionVersionId ?? (unchanged ? previous.sectionVersionId : undefined),
      introducedBy: unchanged && previous.number === number ? previous.introducedBy : String(row.revisionId),
    };
    latest.set(key, entry);
    if (sectionId) entries.set(String(row.revisionId), entry);
  }
  return { latest, entries };
}

function previewRows(rows) {
  return rows.map(({ sectionId, parentSectionId, title, number, bodyJson, sectionRevisionNumber, draftSectionVersion }) => ({
    _id: String(sectionId), parentSectionId, title, number, bodyJson,
    ...(sectionRevisionNumber ? { versionLabel: revisionLabel(sectionRevisionNumber), draftSectionVersion } : {}),
  }));
}

function draftSectionVersionFor(section, previous, live) {
  const unchanged = previous?.contentHash === section.contentHash && String(previous.revisionId) === String(live?._id);
  return { unchanged, number: unchanged ? previous.number : (previous?.number ?? 0) + 1 };
}

async function previewDraftRows(rows, chain) {
  const { latest } = await sectionTimeline(chain);
  return previewRows(rows.map((row) => {
    const version = draftSectionVersionFor(row, latest.get(row.sectionId), chain[0]);
    return { ...row, sectionRevisionNumber: version.number, draftSectionVersion: !version.unchanged };
  }));
}

async function previewPublishedDocumentRows(document, revision, rows) {
  if (rows.every((row) => row.sectionRevisionNumber)) return previewRows(rows);
  const chain = await publishedChain(document, true);
  const index = chain.findIndex((item) => String(item._id) === String(revision._id));
  if (index < 0) fail(404, 'Published revision not found.');
  const { latest } = await sectionTimeline(chain.slice(index));
  return previewRows(rows.map((row) => ({
    ...row, sectionRevisionNumber: row.sectionRevisionNumber ?? latest.get(String(row.sectionId))?.number,
  })));
}

function sectionBranch(rows, sectionId) {
  const included = new Set();
  return rows.filter((row) => {
    const id = String(row.sectionId);
    if (id !== sectionId && !included.has(String(row.parentSectionId))) return false;
    included.add(id);
    return true;
  });
}

async function documentPreview(document, includePrevious) {
  const [draft, chain] = await Promise.all([draftSnapshot(document), publishedChain(document, true)]);
  const live = chain[0];
  const isDraft = !live || draft.contentHash !== live.contentHash;
  const number = (live?.revisionNumber ?? 0) + 1;
  const versions = (includePrevious ? chain : chain.slice(0, 1))
    .map((revision, index) => revisionSummary(revision, index ? 'Previous' : 'Live'));
  if (isDraft) versions.unshift({ id: 'draft', number, label: revisionLabel(number), status: 'Draft' });
  return { title: draft.title, sections: isDraft ? await previewDraftRows(draft.sections, chain) : previewRows(draft.sections), versions };
}

async function sectionVersions(document, sectionId, includePrevious) {
  const [draft, chain] = await Promise.all([draftSnapshot(document), publishedChain(document, true)]);
  const active = draft.byId.get(sectionId);
  const { latest, entries } = await sectionTimeline(chain, sectionId);
  const revisionById = new Map(chain.map((item) => [String(item._id), item]));
  const versions = [];
  const shown = new Set();
  for (const [index, revision] of chain.entries()) {
    if (index && !includePrevious) break;
    const row = entries.get(String(revision._id));
    if (!row || shown.has(row.number)) continue;
    shown.add(row.number);
    const introduced = revisionById.get(row.introducedBy) ?? revision;
    versions.push({ ...revisionSummary(introduced, index ? 'Previous' : 'Live', row.number), id: String(revision._id) });
  }
  const saved = entries.get(String(chain[0]?._id));
  const last = latest.get(sectionId);
  const draftNumber = (last?.number ?? 0) + 1;
  if ((active && active.contentHash !== saved?.contentHash) || !versions.length) {
    versions.unshift({ id: 'draft', number: draftNumber, label: revisionLabel(draftNumber), status: 'Draft' });
  }
  return { versions, draftLabel: revisionLabel(draftNumber) };
}

async function reviewedDraft(document) {
  const [draft, live] = await Promise.all([draftSnapshot(document), liveRevision(document)]);
  if (!draft.sections.length) fail(409, 'Add an active section before publishing.');
  if (live?.contentHash === draft.contentHash) fail(409, 'There are no content changes to publish.');
  const previous = live ? await revisionSections(live._id) : [];
  return { draft, live, changes: sectionChanges(previous, draft.sections), titleChanged: Boolean(live && live.title !== draft.title) };
}

function reviewSecret() {
  if (!process.env.JWT_SECRET) fail(503, 'Document publication is unavailable.');
  return process.env.JWT_SECRET;
}

async function review(document, userId) {
  const { draft, live, changes, titleChanged } = await reviewedDraft(document);
  const id = new Types.ObjectId();
  const token = jwt.sign({
    reviewId: String(id), documentId: String(document._id), liveId: live ? String(live._id) : null, hash: draft.contentHash,
  }, reviewSecret(), { algorithm: 'HS256', audience: tokenAudience, subject: String(userId), expiresIn: '20m' });
  return {
    token, label: revisionLabel((live?.revisionNumber ?? 0) + 1), titleChanged, changes,
    title: draft.title, sections: await previewDraftRows(draft.sections, await publishedChain(document, true)),
  };
}

async function publish(document, userId, token, revisionNote) {
  if (typeof token !== 'string' || typeof revisionNote !== 'string' || !revisionNote.trim() || revisionNote.trim().length > 1000) {
    fail(400, 'A review and a revision note of up to 1,000 characters are required.');
  }
  let reviewed;
  const secret = reviewSecret();
  try {
    reviewed = jwt.verify(token, secret, { algorithms: ['HS256'], audience: tokenAudience, subject: String(userId) });
  } catch {
    fail(409, 'Review the current draft before publishing.');
  }
  if (reviewed.documentId !== String(document._id)) fail(409, 'Review the current draft before publishing.');
  const chain = await publishedChain(document, true);
  const published = chain.find((revision) => String(revision.reviewId) === reviewed.reviewId);
  if (published) return { revision: revisionSummary(published, published === chain[0] ? 'Live' : 'Previous'), alreadyPublished: true };

  const liveId = document.publishedRevisionId ? String(document.publishedRevisionId) : null;
  if (reviewed.liveId !== liveId) fail(409, 'The live version changed. Review the draft again.');
  const { draft, live, changes, titleChanged } = await reviewedDraft(document);
  if (reviewed.hash !== draft.contentHash) fail(409, 'The saved draft changed. Review it again before publishing.');

  // Each attempt owns its stage. A lost response or failed stage cannot overwrite a published snapshot.
  const fields = {
    reviewId: reviewed.reviewId, documentId: document._id, revisionNumber: (live?.revisionNumber ?? 0) + 1,
    previousRevisionId: live?._id ?? null, publishedBy: userId, publishedAt: new Date(),
    title: draft.title, applicablePageLink: document.applicablePageLink, audience: copyAudience(document),
    revisionNote: revisionNote.trim(), contentHash: draft.contentHash, changes, titleChanged,
  };
  const { latest } = await sectionTimeline(chain);
  const revision = await Revision.create(fields);
  const candidates = [];
  const manifest = draft.sections.map(({ title, bodyJson, ...section }) => {
    const previous = latest.get(section.sectionId);
    const { unchanged, number: sectionRevisionNumber } = draftSectionVersionFor(section, previous, live);
    let sectionVersionId = unchanged ? previous.sectionVersionId : undefined;
    if (!sectionVersionId) {
      sectionVersionId = new Types.ObjectId(hash([section.sectionId, sectionRevisionNumber, section.contentHash]).slice(0, 24));
      candidates.push({
        updateOne: {
          filter: { _id: sectionVersionId },
          update: { $setOnInsert: {
            documentId: document._id, sectionId: new Types.ObjectId(section.sectionId),
            revisionNumber: sectionRevisionNumber, title, bodyJson, contentHash: section.contentHash,
          } },
          upsert: true,
        },
      });
    }
    return { ...section, revisionId: revision._id, sectionVersionId, sectionRevisionNumber };
  });
  if (candidates.length) await SectionVersion.collection.bulkWrite(candidates);
  await RevisionSection.insertMany(manifest);
  const matched = await Document.updateOne(
    { _id: document._id, publishedRevisionId: document.publishedRevisionId ?? null, archivedAt: null },
    { $set: { publishedRevisionId: revision._id }, $inc: { __v: 1 } },
  );
  if (!matched.modifiedCount) fail(409, 'The document changed. Review the draft again.');
  return { revision: revisionSummary(revision, 'Live'), alreadyPublished: false, changes };
}

async function finishDocumentRestore(document) {
  const pending = document.pendingDraftRestore;
  if (!pending) return null;
  const revision = await Revision.findOne({ _id: pending.revisionId, documentId: document._id }).lean();
  if (!revision) fail(409, 'The revision for the draft restore is unavailable.');
  const rows = await revisionSections(revision._id);
  const targets = new Set(rows.map((row) => String(row.sectionId)));
  const current = await Section.find({ documentId: document._id, archivedAt: null }).select('_id').lean();
  const extras = current.filter((item) => !targets.has(String(item._id)));
  const liveSources = new Map();
  if (extras.length) {
    const { latest } = await sectionTimeline(await publishedChain(document, true));
    const sources = extras.map(({ _id }) => latest.get(String(_id))).filter(Boolean);
    if (sources.length) {
      const prior = await RevisionSection.find({ $or: sources.map(({ revisionId, sectionId }) => ({ revisionId, sectionId })) }).lean();
      for (const row of await hydrateRevisionSections(prior)) liveSources.set(String(row.sectionId), row);
    }
  }
  const setSection = (id, values) => ({
    updateOne: {
      filter: { _id: id, documentId: document._id, purgeStartedAt: null, draftRestoreToken: { $ne: pending.token } },
      update: {
        $set: { ...values, draftRestoreToken: pending.token, updatedAt: pending.startedAt },
        $inc: { draftRestoreGeneration: 1, __v: 1 },
      },
    },
  });
  const writes = rows.map((row) => setSection(row.sectionId, {
    title: row.title, bodyJson: row.bodyJson, archivedAt: null,
    parentSectionId: row.parentSectionId ?? null, sortOrder: row.position,
  }));
  for (const { _id } of extras) {
    const original = liveSources.get(String(_id));
    writes.push(setSection(_id, {
      archivedAt: pending.startedAt,
      ...(original ? { title: original.title, bodyJson: original.bodyJson }
        : { bodyJson: { type: 'doc', content: [{ type: 'paragraph' }] } }),
    }));
  }
  // This is the only operation that rewrites parent IDs. All IDs come from committed manifests.
  if (writes.length) await Section.collection.bulkWrite(writes);
  const finished = await Document.updateOne(
    { _id: document._id, 'pendingDraftRestore.token': pending.token },
    {
      $set: { title: revision.title },
      $unset: { pendingDraftRestore: 1 },
      $inc: { draftRestoreGeneration: 1, __v: 1 },
    },
  );
  if (!finished.modifiedCount) fail(409, 'The document draft changed while restoring.');
  return { revisionId: revision._id, label: revisionLabel(revision.revisionNumber), requestedBy: pending.requestedBy };
}

async function restoreDocument(document, revision, userId) {
  const rows = await revisionSections(revision._id);
  const ids = rows.map((row) => row.sectionId);
  if (ids.length !== await Section.countDocuments({ documentId: document._id, _id: { $in: ids }, purgeStartedAt: null })) {
    fail(409, 'A section required by this revision is unavailable.');
  }
  document.pendingDraftRestore = { revisionId: revision._id, token: new Types.ObjectId(), requestedBy: userId, startedAt: new Date() };
  await document.save();
  return finishDocumentRestore(document);
}

async function restoreSection(section, revision) {
  const row = await RevisionSection.findOne({ revisionId: revision._id, sectionId: section._id }).lean();
  if (!row) fail(404, 'This section does not exist in the selected revision.');
  const [source] = await hydrateRevisionSections([row]);
  section.title = source.title;
  section.bodyJson = source.bodyJson;
  section.draftRestoreGeneration = (section.draftRestoreGeneration ?? 0) + 1;
  await section.save();
  return section;
}

module.exports = {
  previewPublishedDocumentRows,
  withDocumentationWrite, documentPreview, sectionVersions, publishedChain, revisionSections, revisionSummary, previewRows, sectionBranch,
  review, publish, snapshot, sectionChanges, revisionLabel, hydrateRevisionSections, restoreDocument, restoreSection, finishDocumentRestore,
  flagDocumentDrafts, flagSectionDrafts,
};
