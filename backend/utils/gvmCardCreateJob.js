// Adds a fleet card in GVM, and only once GVM shows it, creates the Hub card.
//
// The Hub card is created exactly like the GVM sync would create it (account as customer, GVM full name as
// driver, GVM status, no site). The Hub-only fields AR typed (make/model, plate, notes) are added on top.
//
// Safety rules, mirroring the card status change:
//  - Save is attempted at most once. The attempt is recorded just before it, and an interrupted request is
//    only ever re-read, never replayed.
//  - "Could not tell" is never treated as "not there". It becomes needs_verification, with no Hub card.
//  - A read-only verify re-checks GVM and finishes the request if the card is there.

const { createHash, randomUUID } = require('node:crypto');
const Fleet = require('../models/Fleet');
const GvmCardCreation = require('../models/GvmCardCreation');

const CARD_CREATE_JOB = 'gvm-card-create';
const PENDING_STATES = ['queued', 'running'];
const QUEUE_HANDOFF_TIMEOUT_MS = 60_000;
const VERIFIED = 'verified';
const NEEDS_VERIFICATION = 'needs_verification';
const FAILED = 'failed';
const CARD_NUMBER = /^\d{16}$/;
const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const fingerprint = (number) => createHash('sha256').update(number).digest('hex');

const publicError = (status, message, request) =>
  Object.assign(new Error(message), { status, request: request ? publicRequest(request) : undefined });

function publicRequest(request) {
  if (!request) return null;
  const { requestId, state, message, requestedAt, verifiedAt, fleetId, accountName, driverName, cardStatus } = request;
  return {
    requestId, state, message, requestedAt, verifiedAt,
    fleetId: fleetId ? String(fleetId) : null,
    accountName, driverName, cardStatus,
    cardEnding: request.fleetCardNumber ? String(request.fleetCardNumber).slice(-4) : '',
  };
}

// What GVM itself reported, in words AR can act on. Never includes a card number.
const GVM_FAILURES = {
  GVM_ACCOUNT_NOT_FOUND: 'GVM has no account with that name, so the card was not created. Create the account in GVM first.',
  GVM_CARD_ALREADY_EXISTS: 'This card already exists in GVM. Run the GVM sync to bring it into Hub.',
  GVM_FORM_MISMATCH: 'GVM did not show the values that were entered, so nothing was saved.',
  GVM_AUTHENTICATION_EXPIRED: 'Hub could not sign in to GVM, so nothing was saved.',
};

function createCardCreateService(queue, { FleetModel = Fleet, RequestModel = GvmCardCreation } = {}) {
  async function load(requestId) {
    return RequestModel.findOne({ requestId }).lean();
  }

  async function get(requestId) {
    const request = await load(requestId);
    if (!request) throw publicError(404, 'Request not found');
    if (PENDING_STATES.includes(request.state) && Date.now() - new Date(request.queuedAt).getTime() > QUEUE_HANDOFF_TIMEOUT_MS) {
      // A process can stop after saving the request but before adding the job. A missing job is grounds for a
      // read-only recheck, never for replaying Save. A failed lookup proves nothing.
      let missing = false;
      try {
        missing = !(await queue.getJob(request.jobId));
      } catch {
        // leave it pending until Redis answers
      }
      if (missing) {
        await RequestModel.updateOne({ requestId, jobId: request.jobId, state: request.state }, {
          $set: { state: NEEDS_VERIFICATION, message: 'The queued request could not be found. Check GVM before retrying.' },
        });
        return publicRequest(await load(requestId));
      }
    }
    return publicRequest(request);
  }

  async function enqueue(request, verifyOnly) {
    const payload = { requestId: request.requestId, jobId: request.jobId, verifyOnly };
    try {
      await queue.add(CARD_CREATE_JOB, payload, { jobId: request.jobId });
    } catch {
      // The queue may already have accepted the job. Never replay a write from an uncertain enqueue.
      const message = 'Could not confirm queuing. Check GVM before requesting this card again.';
      await RequestModel.updateOne({ requestId: request.requestId, jobId: request.jobId, state: 'queued' }, {
        $set: { state: NEEDS_VERIFICATION, message },
      });
      throw publicError(503, message, await load(request.requestId));
    }
    return publicRequest(request);
  }

  async function request(input, requestedBy) {
    const fleetCardNumber = clean(input?.fleetCardNumber).replace(/\s/g, '');
    const accountName = clean(input?.accountName);
    const driverName = clean(input?.driverName);
    const cardStatus = input?.cardStatus === 'inactive' ? 'inactive' : 'active';
    if (!CARD_NUMBER.test(fleetCardNumber)) throw publicError(400, 'Card number must be exactly 16 digits');
    if (!accountName) throw publicError(400, 'Account name is required');
    if (!driverName) throw publicError(400, 'Driver name is required');
    if (accountName.length > 200 || driverName.length > 200) throw publicError(400, 'Account or driver name is too long');
    if (input?.cardStatus !== undefined && !['active', 'inactive'].includes(input.cardStatus)) {
      throw publicError(400, 'Status must be active or inactive');
    }

    if (await FleetModel.exists({ fleetCardNumber })) throw publicError(409, 'Card number already exists');

    const open = await RequestModel.findOne({
      fleetCardNumber, state: { $in: [...PENDING_STATES, NEEDS_VERIFICATION] },
    }).lean();
    if (open) {
      if (PENDING_STATES.includes(open.state)) return publicRequest(open);
      throw publicError(409, 'An earlier request for this card needs checking first', open);
    }

    const requestId = randomUUID();
    const created = await RequestModel.create({
      requestId, jobId: `${CARD_CREATE_JOB}-${requestId}`, requestedBy: String(requestedBy ?? ''),
      fleetCardNumber, accountName, driverName, cardStatus,
      vehicleMakeModel: clean(input?.vehicleMakeModel), numberPlate: clean(input?.numberPlate),
      notes: String(input?.notes ?? '').trim(),
    });
    return enqueue(created.toObject(), false);
  }

  async function verify(requestId) {
    const previous = await load(requestId);
    if (!previous) throw publicError(404, 'Request not found');
    if (previous.state !== NEEDS_VERIFICATION) throw publicError(409, 'This request does not need verification', previous);
    const jobId = `${CARD_CREATE_JOB}-${randomUUID()}`;
    const claimed = await RequestModel.updateOne(
      { requestId, jobId: previous.jobId, state: NEEDS_VERIFICATION },
      { $set: { state: 'queued', jobId, queuedAt: new Date(), message: 'Checking GVM for the card.' } },
    );
    if (!claimed.matchedCount) throw publicError(409, 'The request changed. Refresh its status.', await load(requestId));
    return enqueue({ ...previous, jobId, state: 'queued' }, true);
  }

  return { get, request, verify };
}

async function runCardCreateJob(
  payload,
  { FleetModel = Fleet, RequestModel = GvmCardCreation, adapter = require('./gvmCardCreateScraper') } = {},
) {
  if (!payload?.requestId || !payload.jobId) throw new Error('Invalid GVM card creation job');
  const runId = randomUUID();
  const claimed = await RequestModel.findOneAndUpdate(
    { requestId: payload.requestId, jobId: payload.jobId, state: { $in: PENDING_STATES } },
    { $set: { state: 'running', runId, message: 'Working in GVM.' } },
    { new: true },
  ).lean();
  if (!claimed) return;

  const owned = { requestId: payload.requestId, jobId: payload.jobId, runId, state: 'running' };
  const finish = (state, message, extra = {}) => RequestModel.updateOne(owned, { $set: { state, message, ...extra } });
  const readOnly = Boolean(payload.verifyOnly || claimed.writeAttemptedAt);
  let writeAttempted = Boolean(claimed.writeAttemptedAt);

  const input = {
    fleetCardNumber: claimed.fleetCardNumber,
    accountName: claimed.accountName,
    driverName: claimed.driverName,
    active: claimed.cardStatus === 'active',
  };
  const beforeSave = async () => {
    const result = await RequestModel.updateOne({ ...owned, writeAttemptedAt: null }, { $set: { writeAttemptedAt: new Date() } });
    if (!result.matchedCount) throw new Error('GVM card creation is no longer eligible');
    writeAttempted = true;
  };

  let observed;
  try {
    observed = readOnly ? await adapter.readGvmCard(input) : await adapter.createGvmCard(input, { beforeSave });
  } catch (error) {
    if (!writeAttempted && !readOnly && GVM_FAILURES[error.code]) return finish(FAILED, GVM_FAILURES[error.code]);
    const uncertain = readOnly || writeAttempted;
    return finish(
      uncertain ? NEEDS_VERIFICATION : FAILED,
      uncertain
        ? 'Could not confirm whether GVM saved the card. Check GVM before retrying.'
        : 'The card could not be created in GVM.',
    );
  }

  if (!observed.exists) {
    // A Save that timed out can still land after this read, so only a later recheck may call it failed.
    const uncertain = writeAttempted && !payload.verifyOnly;
    return finish(
      uncertain ? NEEDS_VERIFICATION : FAILED,
      uncertain
        ? 'GVM does not show the card yet. Check GVM again before retrying.'
        : 'The card is not in GVM, so nothing was created in Hub.',
    );
  }

  // GVM shows the card. Create the Hub card the way the sync would, then add what only Hub keeps.
  const card = {
    fleetCardNumber: claimed.fleetCardNumber,
    customerName: observed.accountName || claimed.accountName,
    driverName: observed.fullName || claimed.driverName,
    status: observed.active ? 'active' : 'inactive',
    vehicleMakeModel: claimed.vehicleMakeModel || '',
    numberPlate: claimed.numberPlate || '',
    notes: claimed.notes || '',
    site: '',
  };
  let fleet;
  try {
    await FleetModel.updateOne({ fleetCardNumber: card.fleetCardNumber }, { $setOnInsert: card }, { upsert: true });
    fleet = await FleetModel.findOne({ fleetCardNumber: card.fleetCardNumber }).select('_id').lean();
  } catch {
    return finish(NEEDS_VERIFICATION, 'The card is in GVM but could not be saved in Hub. Use Verify to try again.');
  }
  return finish(VERIFIED, 'Created in GVM and verified.', { verifiedAt: new Date(), fleetId: fleet?._id ?? null });
}

async function markCardCreateJobFailed(payload, RequestModel = GvmCardCreation) {
  if (!payload?.requestId || !payload.jobId) return;
  return RequestModel.updateOne(
    { requestId: payload.requestId, jobId: payload.jobId, state: { $in: PENDING_STATES } },
    { $set: { state: NEEDS_VERIFICATION, message: 'The worker stopped before confirming the result. Check GVM before retrying.' } },
  );
}

module.exports = { CARD_CREATE_JOB, createCardCreateService, runCardCreateJob, markCardCreateJobFailed, fingerprint };
