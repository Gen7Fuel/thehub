/**
 * Manual run of the GVM fleet card sync. The work runs in the background worker on the GVM queue, so it never
 * overlaps a GVM price post (the queue processes one browser job at a time).
 *
 *   POST /api/gvm-cards/sync          start a sync; 202 with its job id, 409 if one is already waiting or running
 *   GET  /api/gvm-cards/sync/:jobId   its state and, once finished, the summary
 */
const express = require("express");
const router = express.Router();
const { gvmQueue } = require("../queues/gvmQueue");
const { CARD_SYNC_JOB } = require("../utils/gvmCardSyncJob");
const { requireFleetCardPermission } = require("../utils/requireFleetCardPermission");
const { GVM_CARD_SYNC } = require("../runtime/cronRegistry");
const { createCardStatusService } = require("../utils/gvmCardStatusJob");
const { createCardCreateService } = require("../utils/gvmCardCreateJob");

const cardStatus = createCardStatusService(gvmQueue);
const cardCreate = createCardCreateService(gvmQueue);

// Adds a card in GVM; the Hub card is created only after GVM shows it.
//   POST /api/gvm-cards/create                    start (202), or follow the one already running
//   GET  /api/gvm-cards/create/:requestId         its state
//   POST /api/gvm-cards/create/:requestId/verify  re-check GVM for a request that needs it
function cardCreateHandler(handler, successCode) {
  return async (req, res) => {
    try {
      return res.status(successCode).json({ request: await handler(req) });
    } catch (error) {
      if ([400, 404, 409, 503].includes(error.status)) {
        return res.status(error.status).json({ message: error.message, request: error.request });
      }
      console.error('[GVM Cards] Could not process a card creation request');
      return res.status(500).json({ message: 'Could not process the GVM card creation request' });
    }
  };
}
router.post('/create', requireFleetCardPermission, cardCreateHandler(
  (req) => cardCreate.request(req.body, req.user._id ?? req.user.id), 202
));
router.get('/create/:requestId', requireFleetCardPermission, cardCreateHandler(
  (req) => cardCreate.get(req.params.requestId), 200
));
router.post('/create/:requestId/verify', requireFleetCardPermission, cardCreateHandler(
  (req) => cardCreate.verify(req.params.requestId), 202
));

function cardStatusHandler(handler, successCode) {
  return async (req, res) => {
    if (!/^[a-f0-9]{24}$/i.test(req.params.id)) {
      return res.status(400).json({ message: 'Invalid fleet card ID' });
    }
    try {
      const change = await handler(req);
      return res.status(successCode).json({ change });
    } catch (error) {
      if ([400, 404, 409, 503].includes(error.status)) {
        return res.status(error.status).json({ message: error.message, change: error.change });
      }
      console.error('[GVM Cards] Could not process a card status request');
      return res.status(500).json({ message: 'Could not process the GVM status request' });
    }
  };
}

router.get('/:id/status', requireFleetCardPermission, cardStatusHandler(
  (req) => cardStatus.get(req.params.id), 200
));
router.post('/:id/status', requireFleetCardPermission, cardStatusHandler(
  (req) => cardStatus.request(req.params.id, req.body?.status, req.user._id ?? req.user.id), 202
));
router.post('/:id/status/verify', requireFleetCardPermission, cardStatusHandler(
  (req) => cardStatus.verify(req.params.id), 202
));

router.post("/sync", requireFleetCardPermission, async (req, res) => {
  try {
    const { enqueueManualCron } = require("../runtime/cronManualQueue");
    const { queueJobId } = await enqueueManualCron({
      jobKey: GVM_CARD_SYNC,
      requestedBy: req.user._id ?? req.user.id,
      trigger: "manual-api",
    });
    return res.status(202).json({ jobId: queueJobId });
  } catch (error) {
    if (error.status === 409) {
      return res.status(409).json({ message: "A card sync is already running", jobId: error.queueJobId });
    }
    console.error("[GVM Cards] Could not start the sync:", error.message);
    return res.status(500).json({ message: "Could not start the card sync" });
  }
});

router.get("/sync/:jobId", requireFleetCardPermission, async (req, res) => {
  try {
    const job = await gvmQueue.getJob(req.params.jobId);
    if (!job || job.name !== CARD_SYNC_JOB) return res.status(404).json({ message: "Sync not found" });
    const state = await job.getState();
    return res.json({
      jobId: job.id,
      state,
      summary: state === "completed" ? job.returnvalue : null,
      error: state === "failed" ? String(job.failedReason || "").split("\n")[0] : null,
    });
  } catch (error) {
    console.error("[GVM Cards] Could not read the sync state:", error.message);
    return res.status(500).json({ message: "Could not read the card sync" });
  }
});

module.exports = router;
