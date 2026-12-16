/**
 * One GVM card sync: read GVM, compare with Hub, apply, and mail the owner when it fails or something new needs review.
 * Card numbers are only ever reported by their last four digits.
 */
const { createHash } = require("node:crypto");
const { getSnapshotNumbers, planCardSync, toBulkOperations } = require("./gvmCardSync");
const { cronLog } = require('../runtime/cronRunContext');

const REPORT_TO = "mohammad@gen7fuel.com";
const REVIEW_HASH_KEY = "gen7hub:gvm-card-sync:review";

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const sameMembership = (first, second) => first.size === second.size && [...first].every((number) => second.has(number));

function defaultDependencies() {
  return {
    readGvmCards: require("./gvmCardsScraper").readGvmCards,
    Fleet: require("../models/Fleet"),
    emailQueue: require("../queues/emailQueue").emailQueue,
    redis: require("./redisClient"),
  };
}

function reviewTable(review) {
  const rows = review.slice(0, 300).map((item) =>
    `<tr><td>${escapeHtml(item.kind)}</td><td>${escapeHtml(item.card)}</td><td>${escapeHtml(item.account)}</td><td>${escapeHtml(item.detail)}</td></tr>`);
  const more = review.length > 300 ? `<p>${review.length - 300} more not shown.</p>` : "";
  return `<table border="1" cellpadding="4" cellspacing="0"><tr><th>Reason</th><th>Card</th><th>Account</th><th>Detail</th></tr>${rows.join("")}</table>${more}`;
}

async function runGvmCardSync({ trigger = "schedule", dryRun = false } = {}, dependencies) {
  const { readGvmCards, Fleet, emailQueue, redis } = dependencies || defaultDependencies();
  const send = (subject, html) => emailQueue.add(`gvm-card-sync-${Date.now()}`, { to: REPORT_TO, subject, html });
  let cardSyncCompleted = false;
  try {
    const snapshot = await readGvmCards({ readOnly: dryRun });
    const sourceNumbers = getSnapshotNumbers(snapshot);
    const { cards, pages } = snapshot;
    const hubCards = await Fleet.find({}, { fleetCardNumber: 1, customerName: 1, driverName: 1, status: 1 }).lean();
    const plan = planCardSync(cards, hubCards);
    const summary = {
      trigger,
      dryRun,
      finishedAt: new Date().toISOString(),
      pages,
      gvmCards: plan.totals.gvm,
      hubCards: plan.totals.hub,
      matched: plan.totals.matched,
      planned: { creates: plan.creates.length, statusChanges: plan.updates.filter((u) => u.field === "status").length,
        driverNames: plan.updates.filter((u) => u.field === "driverName").length,
        customerNames: plan.updates.filter((u) => u.field === "customerName").length,
        removals: plan.removals.length },
      review: plan.review.length,
      reviewByReason: plan.review.reduce((all, item) => ({ ...all, [item.kind]: (all[item.kind] || 0) + 1 }), {}),
      blockers: plan.blockers,
      created: 0,
      updated: 0,
      removed: 0,
      removalVerified: false,
    };

    if (plan.removals.length && (dryRun || !plan.blockers.length)) {
      try {
        const verification = await readGvmCards({ readOnly: dryRun });
        summary.removalVerified = sameMembership(sourceNumbers, getSnapshotNumbers(verification));
        if (!summary.removalVerified) plan.blockers.push('the two GVM reads listed different card numbers');
      } catch {
        plan.blockers.push('the second GVM read did not verify the full card list');
      }
    }
    if (dryRun) return { ...summary, reviewItems: plan.review };

    cronLog.info('Compared source and Hub fleet cards', {
      pages, sourceCards: summary.gvmCards, hubCards: summary.hubCards, matched: summary.matched,
      plannedCreates: summary.planned.creates, plannedRemovals: summary.planned.removals,
      removalVerified: summary.removalVerified, reviewCount: summary.review, blockerCount: summary.blockers.length,
    });

    if (plan.blockers.length) throw new Error(`SYNC_REFUSED: ${plan.blockers.join("; ")}. Nothing was changed.`);
    const operations = toBulkOperations(plan);
    if (operations.length) {
      let result;
      try {
        result = await Fleet.bulkWrite(operations, { ordered: false });
      } catch {
        throw new Error('Fleet card additions or updates failed. The sync did not attempt any removals.');
      }
      summary.created = result.upsertedCount || 0;
      summary.updated = result.modifiedCount || 0;
    }
    if (plan.removals.length) {
      const deletions = plan.removals.map((card) => ({ deleteOne: { filter: card } }));
      try {
        const result = await Fleet.bulkWrite(deletions, { ordered: false });
        summary.removed = result.deletedCount || 0;
      } catch (error) {
        cronLog.error('Fleet card removal batch failed', {
          plannedRemovals: plan.removals.length, removed: error.result?.deletedCount ?? null,
        });
        throw new Error('Fleet card removal failed. Some changes may have been applied.');
      }
      cronLog.info('Fleet card removals applied', { plannedRemovals: plan.removals.length, removed: summary.removed });
    }
    const currentCards = await Fleet.find({}, { fleetCardNumber: 1, _id: 0 }).lean();
    const currentNumbers = new Set(currentCards.map((card) => String(card.fleetCardNumber ?? '').trim()));
    if (currentCards.length !== sourceNumbers.size || !sameMembership(sourceNumbers, currentNumbers)) {
      throw new Error('Hub fleet cards differ from the verified GVM list after the sync. Another change or a partial write may have occurred.');
    }
    cardSyncCompleted = true;
    cronLog.info('Fleet card changes applied', { created: summary.created, updated: summary.updated, removed: summary.removed });
    console.log(`[GVM Cards] Sync done: ${JSON.stringify(summary)}`);

    // mail only when the list of things to review has changed, so the same items are not sent every evening
    if (plan.review.length) {
      const fingerprint = createHash("sha256")
        .update(JSON.stringify(plan.review.map((r) => [r.kind, r.card, r.account, r.detail]).sort())).digest("hex");
      if ((await redis.get(REVIEW_HASH_KEY)) !== fingerprint) {
        const reviewEmail = await send(`GVM fleet card sync: ${plan.review.length} item(s) to review`,
          `<p>Created ${summary.created}, updated ${summary.updated}, removed ${summary.removed}. GVM lists ${summary.gvmCards} cards, Hub had ${summary.hubCards}.</p>${reviewTable(plan.review)}`);
        cronLog.info('Fleet card review email queued', { queueJobId: reviewEmail?.id });
        await redis.set(REVIEW_HASH_KEY, fingerprint);
      }
    }
    return summary;
  } catch (error) {
    if (cardSyncCompleted) {
      cronLog.error('Card sync completed but the review notification failed');
      cronLog.partial('review_notification_failed');
    }
    if (!dryRun) {
      await send("GVM fleet card sync failed",
        `<p>The ${escapeHtml(trigger)} sync of GVM fleet cards did not complete.</p><pre>${escapeHtml(String(error.message).split("\n")[0].split(" Caption:")[0])}</pre>`);
    }
    throw error;
  }
}

module.exports = { runGvmCardSync, REPORT_TO };
