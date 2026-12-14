const { createWorker } = require('../runtime/workers');
const fs = require("fs");
const { Queue, UnrecoverableError } = require("bullmq");
const connection = require("../utils/redisClient");

// Resolve files where the producer runs; workers have a separate filesystem.
class EmailQueue extends Queue {
  async add(name, data, options) {
    const payload = data.attachments
      ? { ...data, attachments: await resolveAttachments(data.attachments) }
      : data;
    return super.add(name, payload, options);
  }
}
const emailQueue = new EmailQueue("emailQueue", {
  connection,
  defaultJobOptions: {
    removeOnComplete: {
      count: 20,
      age: 1800, // Keep completed jobs for 30 minutes
    },
    removeOnFail: {
      count: 100, // Keep up to 100 failed jobs
      age: 259200, // Keep failed jobs for 3 days (72 hours)
    },
  },
});

async function resolveAttachments(attachments = []) {
  return Promise.all(
    attachments.map(async (att) => {
      if (att.path) {
        const buf = await fs.promises.readFile(att.path);
        return { filename: att.filename, content: buf.toString("base64"), encoding: "base64" };
      }
      if (Buffer.isBuffer(att.content)) {
        return { filename: att.filename, content: att.content.toString("base64"), encoding: "base64", contentType: att.contentType };
      }
      return att;
    })
  );
}

// Stable for every run of the same job (including a stalled-job re-run), so the relay can
// refuse a second delivery. The timestamp keeps keys unique if Redis is restored and its
// job id counter restarts.
function idempotencyKey(job) {
  if (job.data.poFleetCardCheckEventId) return `poFleetCardCheck:${job.data.poFleetCardCheckEventId}`;
  return `emailQueue:${job.id}${job.timestamp ? `:${job.timestamp}` : ""}`;
}

async function processEmailJob(job, { recordCardDelivery } = {}) {
  const { attachments, auditVisitorReportDispatchId, poFleetCardCheckEventId, ...rest } = job.data;
  if (poFleetCardCheckEventId && !recordCardDelivery) {
    recordCardDelivery = require('../services/poFleetCardCheckNotifications').setPoFleetCardCheckDelivery;
  }
  async function recordFinalCardFailure(status) {
    try {
      await recordCardDelivery(poFleetCardCheckEventId, status);
    } catch {
      console.error('[PO card check] Could not record the notification failure state.');
    }
  }
  const resolved = await resolveAttachments(attachments);
  const key = idempotencyKey(job);

  const res = await fetch(`${process.env.EMAIL_SERVICE_URL}/send`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": process.env.EMAIL_SERVICE_API_KEY,
      "Idempotency-Key": key,
    },
    body: JSON.stringify({
      ...rest,
      ...(resolved.length > 0 && { attachments: resolved }),
    }),
    // Safe to abort: a repeat with the same key never sends a second copy.
    signal: AbortSignal.timeout(Number(process.env.EMAIL_SERVICE_TIMEOUT_MS) || 180000),
  }).catch(async (error) => {
    if (!poFleetCardCheckEventId) throw error;
    await recordFinalCardFailure('unknown');
    throw new UnrecoverableError('PO fleet card alert delivery could not be confirmed.');
  });

  if (!res.ok) {
    // 409/502 ambiguous_delivery means the message may already have been delivered. The job
    // fails (retries are off) and an operator reconciles it against the relay before replay.
    const body = await res.json().catch(() => ({}));
    if (poFleetCardCheckEventId) {
      // The relay explicitly distinguishes temporary errors before any delivery
      // from ambiguous delivery. Only the former are retried automatically.
      if (res.status === 503 && body?.retryable === true) {
        if (Number(job.attemptsMade || 0) + 1 >= Number(job.opts?.attempts || 1)) {
          await recordFinalCardFailure('failed');
        }
        throw new Error('PO fleet card alert relay is temporarily unavailable.');
      }
      const uncertain = body?.retryable !== false && (res.status === 409 || res.status >= 500);
      await recordFinalCardFailure(uncertain ? 'unknown' : 'failed');
      throw new UnrecoverableError(uncertain
        ? 'PO fleet card alert delivery could not be confirmed.'
        : 'PO fleet card alert was rejected by the relay.');
    }
    throw new Error(`${body.error ?? `email-service responded ${res.status}`} (Idempotency-Key ${key})`);
  }

  if (poFleetCardCheckEventId) {
    try {
      await recordCardDelivery(poFleetCardCheckEventId, 'sent');
    } catch {
      // Retrying the same event key lets the relay acknowledge the existing send.
      throw new Error('Could not record confirmed PO fleet card alert delivery.');
    }
  }
  if (auditVisitorReportDispatchId) {
    const { StationAuditVisitorReportDispatch } = require("../models/station-audits");
    await StationAuditVisitorReportDispatch.updateOne(
      { _id: auditVisitorReportDispatchId },
      { $set: { status: "sent", sentAt: new Date(), lastError: "" } }
    );
  }
}

const emailWorker = createWorker(
  "emailQueue",
  async (job) => {
    try {
      console.log(`📧 Processing email job ${job.id} for ${job.data.to}`);
      await processEmailJob(job);
      console.log(`✅ Email job ${job.id} completed`);
    } catch (error) {
      console.error(`❌ Email job ${job.id} failed:`, error);
      throw error;
    }
  },
  { connection }
);

emailWorker?.on("failed", (job, err) => {
  console.error(`🚨 Email job ${job?.id || "unknown"} failed:`, err.message);
  const dispatchId = job?.data?.auditVisitorReportDispatchId;
  const configuredAttempts = Number(job?.opts?.attempts || 1);
  if (dispatchId && Number(job?.attemptsMade || 0) >= configuredAttempts) {
    const { StationAuditVisitorReportDispatch } = require("../models/station-audits");
    void StationAuditVisitorReportDispatch.updateOne(
      { _id: dispatchId },
      { $set: { status: "failed", lastError: String(err.message || err).slice(0, 1000) } }
    ).catch((updateError) => console.error("Failed to record visitor report email failure:", updateError));
  }
});

emailWorker?.on("completed", (job) => {
  console.log(`🎉 Email job ${job.id} completed successfully`);
});

module.exports = { emailQueue, emailWorker, resolveAttachments, processEmailJob };
