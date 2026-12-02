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
