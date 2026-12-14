const { DateTime } = require('luxon');
const { PoFleetCardCheck } = require('../models/PoFleetCardCheck');

const RECIPIENT = 'mohammad@gen7fuel.com';
const RETRY_DELAY_MS = 5 * 60 * 1000;
const BATCH_SIZE = 50;
const RETAIN_JOB_SECONDS = 7 * 24 * 60 * 60;

function emailFor(event) {
  const zone = DateTime.fromJSDate(event.checkedAt, { zone: event.timezone || 'America/Toronto' });
  const when = (zone.isValid ? zone : DateTime.fromJSDate(event.checkedAt, { zone: 'UTC' }))
    .toFormat('ccc, LLL d, yyyy, h:mm:ss a ZZZZ');
  return {
    to: RECIPIENT,
    subject: 'PO fleet card check requires review',
    text: [
      'A fleet card check in Purchase Orders returned a non-active result.',
      '',
      `Site: ${event.site}`,
      `Date and time: ${when}`,
      `Card ending in: ${event.cardLast4}`,
      `Status: ${event.status.replaceAll('_', ' ')}`,
      `Hub account: ${event.hubAccount || 'Unavailable'}`,
      `Fleet customer: ${event.fleetCustomerName || 'Unavailable'}`,
      `Reference: ${event._id}`,
      '',
      'View the full exception history in Desk → Hub → PO Card Check Log.',
    ].join('\n'),
    poFleetCardCheckEventId: String(event._id),
  };
}

async function dispatchPoFleetCardCheckNotifications({
  events = PoFleetCardCheck,
  queue = require('../queues/emailQueue').emailQueue,
  now = new Date(),
  logger = console,
} = {}) {
  const pending = await events.find({
    notificationStatus: 'pending',
    notificationAvailableAt: { $lte: now },
  }).sort({ notificationAvailableAt: 1, _id: 1 }).limit(BATCH_SIZE).lean();
  let queued = 0;
  let deferred = 0;
  for (const event of pending) {
    const guard = { _id: event._id, notificationStatus: 'pending' };
    try {
      await queue.add('po-fleet-card-check-notification', emailFor(event), {
        jobId: `po-fleet-card-check-${event._id}`,
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: { age: RETAIN_JOB_SECONDS },
        removeOnFail: { age: RETAIN_JOB_SECONDS },
      });
      await events.updateOne(guard, { $set: { notificationStatus: 'queued' } });
      queued++;
    } catch {
      // An uncertain enqueue can be repeated with the same job ID.
      deferred++;
      await events.updateOne(guard, {
        $set: { notificationAvailableAt: new Date(now.getTime() + RETRY_DELAY_MS) },
      }).catch(() => logger.error('[PO card check] Could not defer the pending notification.'));
    }
  }
  if (deferred) logger.warn(`[PO card check] ${deferred} notification(s) remain pending and will be retried.`);
  return { queued, deferred };
}

async function setPoFleetCardCheckDelivery(eventId, status) {
  await PoFleetCardCheck.updateOne(
    { _id: eventId, notificationStatus: { $in: ['pending', 'queued'] } },
    { $set: {
      notificationStatus: status,
      ...(status === 'sent' && { notificationSentAt: new Date() }),
    } },
  );
}

module.exports = { dispatchPoFleetCardCheckNotifications, setPoFleetCardCheckDelivery };
