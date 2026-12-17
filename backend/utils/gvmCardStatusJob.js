const { createHash, randomUUID } = require('node:crypto');
const Fleet = require('../models/Fleet');

const CARD_STATUS_JOB = 'gvm-card-status';
const EDITABLE_STATUSES = ['active', 'inactive'];
const PENDING_STATES = ['queued', 'running'];
const QUEUE_HANDOFF_TIMEOUT_MS = 60_000;
const VERIFIED = 'verified';
const NEEDS_VERIFICATION = 'needs_verification';
const FAILED = 'failed';
const cardFingerprint = number => createHash('sha256').update(number).digest('hex');

function publicChange(change) {
  if (!change) return null;
  const { requestId, requestedStatus, state, requestedAt, verifiedAt, observedStatus, message } = change;
  return { requestId, requestedStatus, state, requestedAt, verifiedAt, observedStatus, message };
}

function cardQuery(FleetModel, fleetId) {
  return FleetModel.findById(fleetId).select('fleetCardNumber status +gvmStatusChange').lean();
}

function jobFilter({ fleetId, requestId, jobId }) {
  return { _id: fleetId, 'gvmStatusChange.requestId': requestId, 'gvmStatusChange.jobId': jobId };
}

function stateUpdate(state, extra = {}) {
  return { $set: Object.fromEntries(
    Object.entries({ state, ...extra }).map(([key, value]) => ['gvmStatusChange.' + key, value])
  ) };
}

function publicError(status, message, change) {
  return Object.assign(new Error(message), { status, change: publicChange(change) });
}

function createCardStatusService(queue, FleetModel = Fleet) {
  async function get(fleetId) {
    const card = await cardQuery(FleetModel, fleetId);
    if (!card) throw publicError(404, 'Fleet card not found');
    const change = card.gvmStatusChange;
    if (PENDING_STATES.includes(change?.state) &&
        Date.now() - change.queuedAt?.getTime() > QUEUE_HANDOFF_TIMEOUT_MS) {
      // A process can stop after reserving the card but before adding the job.
      // A missing job is grounds for a read-only recheck, never for replaying Save.
      // BullMQ resolves to undefined for a missing job. A failed lookup proves nothing.
      let missing = false;
      try {
        missing = !(await queue.getJob(change.jobId));
      } catch {
        // Leave the request pending until Redis answers.
      }
      if (missing) {
        const filter = { _id: fleetId, 'gvmStatusChange.jobId': change.jobId,
          'gvmStatusChange.state': change.state };
        await FleetModel.updateOne(filter, stateUpdate(NEEDS_VERIFICATION, {
          message: 'The queued request could not be found. Check GVM before retrying.',
        }));
        return publicChange((await cardQuery(FleetModel, fleetId))?.gvmStatusChange);
      }
    }
    return publicChange(change);
  }

  async function enqueue(fleetId, change, verifyOnly) {
    const payload = { fleetId: String(fleetId), requestId: change.requestId, jobId: change.jobId, verifyOnly };
    try {
      await queue.add(CARD_STATUS_JOB, payload, { jobId: change.jobId });
    } catch {
      // The queue may already have accepted the job. Never replay a write from an uncertain enqueue.
      const message = 'Could not confirm queuing. Check GVM before requesting another status change.';
      await FleetModel.updateOne({ ...jobFilter(payload), 'gvmStatusChange.state': 'queued' },
        stateUpdate(NEEDS_VERIFICATION, { message }));
      throw publicError(503, message, await get(fleetId));
    }
    return publicChange(change);
  }

  async function request(fleetId, requestedStatus, requestedBy) {
    if (!EDITABLE_STATUSES.includes(requestedStatus)) throw publicError(400, 'Choose active or inactive');
    const card = await cardQuery(FleetModel, fleetId);
    if (!card) throw publicError(404, 'Fleet card not found');
    if (!EDITABLE_STATUSES.includes(card.status) || !/^[0-9]{16}$/.test(card.fleetCardNumber)) {
      throw publicError(409, 'Only active or inactive cards with a valid card number can be changed');
    }
    const existing = card.gvmStatusChange;
    if (PENDING_STATES.includes(existing?.state) && existing.requestedStatus === requestedStatus) return publicChange(existing);
    if ([...PENDING_STATES, NEEDS_VERIFICATION].includes(existing?.state)) {
      throw publicError(409, 'Resolve the current GVM status request first', existing);
    }

    const requestId = randomUUID();
    const requestedAt = new Date();
    const change = {
      requestId, jobId: `gvm-card-status-${requestId}`, requestedStatus,
      requestedBy: String(requestedBy), requestedAt, queuedAt: requestedAt, state: 'queued',
      cardHash: cardFingerprint(card.fleetCardNumber),
    };
    const claimed = await FleetModel.updateOne({
      _id: fleetId, fleetCardNumber: card.fleetCardNumber, status: card.status,
      'gvmStatusChange.requestId': existing?.requestId ?? { $exists: false },
      'gvmStatusChange.state': { $nin: [...PENDING_STATES, NEEDS_VERIFICATION] },
    }, { $set: { gvmStatusChange: change } });
    if (!claimed.matchedCount) throw publicError(409, 'The fleet card or request changed. Refresh its status.', await get(fleetId));
    return enqueue(fleetId, change, false);
  }

  async function verify(fleetId) {
    const card = await cardQuery(FleetModel, fleetId);
    if (!card) throw publicError(404, 'Fleet card not found');
    const previous = card.gvmStatusChange;
    if (previous?.state !== NEEDS_VERIFICATION) throw publicError(409, 'This request does not need verification', previous);
    const jobId = `gvm-card-status-${randomUUID()}`;
    const claimed = await FleetModel.updateOne({
      ...jobFilter({ fleetId, requestId: previous.requestId, jobId: previous.jobId }),
      'gvmStatusChange.state': NEEDS_VERIFICATION,
    }, stateUpdate('queued', { jobId, queuedAt: new Date(), message: 'Checking the saved status in GVM.' }));
    if (!claimed.matchedCount) throw publicError(409, 'The request changed. Refresh its status.', await get(fleetId));
    return enqueue(fleetId, { ...previous, jobId, state: 'queued', message: 'Checking the saved status in GVM.' }, true);
  }

  return { get, request, verify };
}

async function runCardStatusJob(payload, { FleetModel = Fleet, adapter = require('./gvmCardStatusScraper') } = {}) {
  if (!payload?.fleetId || !payload.requestId || !payload.jobId) throw new Error('Invalid GVM card job');
  const filter = jobFilter(payload);
  const runId = randomUUID();
  const card = await FleetModel.findOneAndUpdate(
    { ...filter, 'gvmStatusChange.state': { $in: PENDING_STATES } },
    stateUpdate('running', { runId, message: 'Checking the card in GVM.' }),
    { new: true }
  ).select('fleetCardNumber status +gvmStatusChange').lean();
  if (!card) return;

  const owned = { ...filter, 'gvmStatusChange.runId': runId, 'gvmStatusChange.state': 'running' };
  const change = card.gvmStatusChange;
  const cardNumber = card.fleetCardNumber;
  const readOnly = payload.verifyOnly || Boolean(change.writeAttemptedAt);
  let writeAttempted = Boolean(change.writeAttemptedAt);
  const finish = (state, extra) => FleetModel.updateOne(owned, stateUpdate(state, extra));
  const beforeSave = async () => {
    const result = await FleetModel.updateOne({
      ...owned, fleetCardNumber: cardNumber, status: { $in: EDITABLE_STATUSES },
      'gvmStatusChange.writeAttemptedAt': { $exists: false },
    }, stateUpdate('running', { writeAttemptedAt: new Date() }));
    if (!result.matchedCount) throw new Error('GVM card change is no longer eligible');
    writeAttempted = true;
  };

  if (!/^[0-9]{16}$/.test(cardNumber) || cardFingerprint(cardNumber) !== change.cardHash ||
      (!readOnly && !EDITABLE_STATUSES.includes(card.status))) {
    return finish(FAILED, { message: 'This card is no longer eligible for a GVM status change.' });
  }
  let observedStatus;
  try {
    observedStatus = readOnly
      ? await adapter.readGvmCardStatus(cardNumber)
      : await adapter.setGvmCardStatus(cardNumber, change.requestedStatus, { beforeSave });
  } catch {
    const uncertain = readOnly || writeAttempted;
    return finish(uncertain ? NEEDS_VERIFICATION : FAILED, {
      message: uncertain
        ? 'Could not confirm the saved status. Check GVM before retrying.'
        : 'The card could not be updated in GVM.',
    });
  }
  if (observedStatus !== change.requestedStatus) {
    // A Save that timed out can still land after this read, so only a later recheck may call it failed.
    const uncertain = writeAttempted && !payload.verifyOnly;
    return finish(uncertain ? NEEDS_VERIFICATION : FAILED, {
      ...(EDITABLE_STATUSES.includes(observedStatus) ? { observedStatus } : {}),
      message: uncertain
        ? 'GVM does not show the requested status yet. Check GVM again before retrying.'
        : 'The saved GVM status does not match the requested status.',
    });
  }

  const verifiedAt = new Date();
  const final = stateUpdate(VERIFIED, { observedStatus, verifiedAt, message: 'Verified in GVM.' });
  const updated = await FleetModel.updateOne({
    ...owned, fleetCardNumber: cardNumber, status: { $in: EDITABLE_STATUSES },
  }, { $set: { ...final.$set, status: observedStatus } });
  if (updated.matchedCount) return;

  const protectedStatus = await FleetModel.updateOne({ ...owned, fleetCardNumber: cardNumber }, stateUpdate(VERIFIED, {
    observedStatus, verifiedAt,
    message: 'Verified in GVM. TheHub card has a protected local status.',
  }));
  if (protectedStatus.matchedCount) return;
  // A number change must never receive verification belonging to the previous card identity.
  return finish(FAILED, { message: 'The fleet card number changed during verification. Refresh the card.' });
}

async function markCardStatusJobFailed(payload, FleetModel = Fleet) {
  if (!payload?.fleetId || !payload.requestId || !payload.jobId) return;
  return FleetModel.updateOne({
    ...jobFilter(payload), 'gvmStatusChange.state': { $in: PENDING_STATES },
  }, stateUpdate(NEEDS_VERIFICATION, { message: 'The worker stopped before confirming the result. Check GVM before retrying.' }));
}

module.exports = { CARD_STATUS_JOB, createCardStatusService, runCardStatusJob, markCardStatusJobFailed };
