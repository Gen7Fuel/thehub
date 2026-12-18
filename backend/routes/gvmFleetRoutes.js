const express = require("express");
const { serviceKeyAuth } = require("../middleware/serviceKeyAuth");

// What AR sees when GVM does not do what was asked.
const MESSAGES = {
  GVM_ACCOUNT_NOT_FOUND: "GVM has no account with that name. Create the account in GVM first.",
  GVM_CARD_OTHER_ACCOUNT: "This card number already belongs to another account in GVM.",
  GVM_CARD_NOT_CONFIRMED: "GVM did not show the new card after saving. Check GVM, then retry.",
  GVM_CARD_LIST_UNCLEAR: "GVM's card list could not be read reliably. Retry in a moment.",
  GVM_PIN_NOT_SAVED: "The card exists in GVM but its PIN did not save. Retry.",
  GVM_FORM_MISMATCH: "GVM did not show the values that were entered, so nothing was saved.",
  GVM_AUTHENTICATION_EXPIRED: "Hub could not sign in to GVM.",
  GVM_ACCOUNT_LIST_UNCLEAR: "GVM's account list could not be read.",
};

/**
 * Machine-to-machine routes, used by Desk when a Fleet Application is approved.
 * Mounted BEFORE the user `auth` middleware in app.js; protected by DESK_SERVICE_KEY.
 * `deps` lets tests replace the browser automation.
 */
function createGvmFleetRouter(deps = {}) {
  const router = express.Router();
  const gvm = () => require("../utils/gvmFleetCard");
  const ensureCard = deps.ensureFleetCard || ((input) => gvm().ensureFleetCard(input));
  const listAccounts = deps.listGvmAccounts || (() => gvm().listGvmAccounts());

  // One browser at a time: GVM shares a single session.
  let queue = Promise.resolve();
  const inTurn = (work) => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  const failed = (res, error) => {
    const message = MESSAGES[error.code];
    console.error("[gvm-fleet]", error.code || error.message);
    return res.status(502).json({ error: message || "GVM did not respond as expected. Retry.", code: error.code || "gvm_failed" });
  };

  router.use(serviceKeyAuth("DESK_SERVICE_KEY"));

  router.get("/accounts", async (req, res) => {
    try {
      return res.json({ ok: true, accounts: await inTurn(listAccounts) });
    } catch (error) {
      return failed(res, error);
    }
  });

  // body: { accountName, cardNumber, driverName }
  router.post("/cards", async (req, res) => {
    const { accountName, cardNumber, driverName } = req.body || {};
    const input = {
      accountName: String(accountName || "").trim(),
      cardNumber: String(cardNumber || "").trim(),
      driverName: String(driverName || "").trim(),
    };
    if (!input.accountName || !input.driverName || !/^\d{16}$/.test(input.cardNumber)) {
      return res.status(400).json({ error: "An account, a driver name and a 16-digit card number are required.", code: "invalid_input" });
    }
    try {
      return res.json({ ok: true, ...(await inTurn(() => ensureCard(input))) });
    } catch (error) {
      return failed(res, error);
    }
  });

  return router;
}

module.exports = createGvmFleetRouter;
module.exports.createGvmFleetRouter = createGvmFleetRouter;
