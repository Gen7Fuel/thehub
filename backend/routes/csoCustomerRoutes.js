const express = require("express");
const ArCustomer = require("../models/ArCustomer");
const { serviceKeyAuth } = require("../middleware/serviceKeyAuth");
const { createCsoCustomer, normalizeCustomerInput, CsoCustomerError } = require("../utils/csoCustomerCreate");

const STATUS_BY_CODE = {
  invalid_input: 400,
  unknown_province: 422,
  not_configured: 503,
};

/**
 * Machine-to-machine route, used by Desk when a Fleet Application is approved.
 * Mounted BEFORE the user `auth` middleware in app.js; it is protected by the
 * shared DESK_SERVICE_KEY instead.
 *
 * `deps` lets tests replace the browser automation and the screenshot upload.
 */
function createCsoCustomerRouter(deps = {}) {
  const router = express.Router();
  const create = deps.createCsoCustomer || createCsoCustomer;

  router.use(serviceKeyAuth("DESK_SERVICE_KEY"));

  // POST /api/cso-customers
  // body: { customerNumber, name, phone, address, province, email }
  router.post("/", async (req, res) => {
    let input;
    try {
      input = normalizeCustomerInput(req.body);
    } catch (error) {
      return res.status(400).json({ error: error.message, code: "invalid_input" });
    }

    try {
      // Already known (an earlier attempt saved it, or the daily sync saw it):
      // never create a second one.
      const existing = await ArCustomer.findOne({ customerId: input.customerNumber }).select("_id").lean();
      if (existing) {
        return res.json({ ok: true, customerNumber: input.customerNumber, alreadyExists: true });
      }

      let uploadScreenshot = deps.uploadScreenshot;
      if (!uploadScreenshot) {
        uploadScreenshot = (buffer, filename) => require("../utils/uploadToCdn").uploadToCdn(buffer, filename);
      }
      await create(input, { uploadScreenshot });

      // Remember it straight away (same shape the sync writes) so a retry after
      // a lost response is recognised, and the AR list shows it immediately.
      await ArCustomer.updateOne(
        { customerId: input.customerNumber },
        {
          $set: { name: input.name },
          $setOnInsert: { creditLimit: null, phone: "", email: "", notes: "" },
        },
        { upsert: true },
      ).catch((e) => console.error("[cso-customers] saved in CSO but ArCustomer upsert failed:", e.message));

      return res.json({ ok: true, customerNumber: input.customerNumber, alreadyExists: false });
    } catch (error) {
      if (error instanceof CsoCustomerError) {
        return res.status(STATUS_BY_CODE[error.code] || 502).json({
          error: error.message,
          code: error.code,
          screenshotUrl: error.screenshotUrl,
        });
      }
      console.error("[cso-customers] unexpected error:", error.message);
      return res.status(500).json({ error: "Unexpected error", code: "server_error" });
    }
  });

  return router;
}

module.exports = createCsoCustomerRouter;
module.exports.createCsoCustomerRouter = createCsoCustomerRouter;
