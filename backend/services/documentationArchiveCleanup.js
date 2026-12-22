const { DateTime } = require('luxon');
const Collection = require('../models/documentation/DocumentationCollection');
const Document = require('../models/documentation/DocumentationDocument');
const Section = require('../models/documentation/DocumentationSection');
const Revision = require('../models/documentation/DocumentationRevision');
const RevisionSection = require('../models/documentation/DocumentationRevisionSection');
const SectionVersion = require('../models/documentation/DocumentationSectionVersion');
const { cronLog } = require('../runtime/cronRunContext');

const zone = 'America/Toronto';

function archiveWindow(params = {}, now = new Date()) {
  if (params.startDate !== undefined || params.endDate !== undefined) {
    const parse = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? DateTime.fromISO(value, { zone }) : DateTime.invalid('invalid date');
    const start = parse(params.startDate);
    const end = parse(params.endDate);
    if (!start.isValid || !end.isValid || start > end) throw new Error('Enter a valid archive date range.');
    return { start: start.toJSDate(), end: end.plus({ days: 1 }).toJSDate() };
  }
  const today = DateTime.fromJSDate(now, { zone });
  if (![1, 15].includes(today.day)) return null;
  const currentMonth = today.startOf('month');
  const previousMonth = currentMonth.minus({ months: 1 });
  const split = previousMonth.set({ day: 15 });
  return today.day === 1
    ? { start: previousMonth.toJSDate(), end: split.toJSDate() }
    : { start: split.toJSDate(), end: currentMonth.toJSDate() };
}

async function deleteDocumentContents(documentId, counts) {
  await RevisionSection.deleteMany({ revisionId: { $in: await Revision.distinct('_id', { documentId }) } });
  await SectionVersion.deleteMany({ documentId });
  counts.sections += (await Section.deleteMany({ documentId })).deletedCount;
  await Revision.deleteMany({ documentId });
  counts.documents += (await Document.deleteOne({ _id: documentId })).deletedCount;
}

async function deleteSectionBranch(section, counts) {
  const ids = [section._id];
  const seen = new Set(ids.map(String));
  let parents = ids.slice();
  while (parents.length) {
    const children = await Section.distinct('_id', { documentId: section.documentId, parentSectionId: { $in: parents } });
    parents = children.filter((id) => !seen.has(String(id)));
    for (const id of parents) seen.add(String(id));
    ids.push(...parents);
  }
  const revisions = await Revision.distinct('_id', { documentId: section.documentId });
  await RevisionSection.deleteMany({ revisionId: { $in: revisions }, sectionId: { $in: ids } });
  await SectionVersion.deleteMany({ documentId: section.documentId, sectionId: { $in: ids } });
  // A purged section must never be restored or remain named in a version's change list.
  await Revision.collection.updateMany({ documentId: section.documentId }, {
    $pull: { changes: { sectionId: { $in: ids.map(String) } } },
  });
  counts.sections += (await Section.deleteMany({ documentId: section.documentId, _id: { $in: ids.slice(1) } })).deletedCount;
  counts.sections += (await Section.deleteOne({ _id: section._id, purgeStartedAt: { $ne: null } })).deletedCount;
}

async function purgeArchived(model, window, resumeInterrupted, purge) {
  const archivedAt = { $gte: window.start, $lt: window.end };
  const filter = resumeInterrupted ? { $or: [{ archivedAt }, { purgeStartedAt: { $type: 'date' } }] } : { archivedAt };
  const candidates = model.find(filter)
    .select('_id documentId purgeStartedAt').lean().cursor();
  for await (const candidate of candidates) {
    const claimed = candidate.purgeStartedAt ? candidate : await model.findOneAndUpdate(
      { _id: candidate._id, archivedAt, purgeStartedAt: null },
      { $set: { purgeStartedAt: new Date() }, $inc: { __v: 1 } },
      { new: true },
    ).lean();
    if (claimed) await purge(claimed);
  }
}

async function runDocumentationArchiveCleanup(params, now) {
  const window = archiveWindow(params, now);
  if (!window) return cronLog.skip('outside_cleanup_schedule');
  const counts = { collections: 0, documents: 0, sections: 0 };
  const resumeInterrupted = params?.startDate === undefined;
  try {
    await purgeArchived(Collection, window, resumeInterrupted, async (collection) => {
      const documents = Document.find({ collectionId: collection._id }).select('_id').lean().cursor();
      for await (const document of documents) await deleteDocumentContents(document._id, counts);
      counts.collections += (await Collection.deleteOne({ _id: collection._id, purgeStartedAt: { $ne: null } })).deletedCount;
    });
    await purgeArchived(Document, window, resumeInterrupted, (document) => deleteDocumentContents(document._id, counts));
    await purgeArchived(Section, window, resumeInterrupted, (section) => deleteSectionBranch(section, counts));
  } catch (error) {
    cronLog.error('Documentation archive cleanup interrupted', counts);
    throw error;
  }
  cronLog.info('Documentation archive cleanup totals', {
    ...counts, start: window.start.toISOString(), endExclusive: window.end.toISOString(),
  });
  if (!Object.values(counts).some(Boolean)) cronLog.skip('no_eligible_archives');
  return counts;
}

module.exports = { archiveWindow, runDocumentationArchiveCleanup, zone };
