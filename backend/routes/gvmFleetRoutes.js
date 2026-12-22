const express = require("express");
const { serviceKeyAuth } = require("../middleware/serviceKeyAuth");
const { createPricebookJobs } = require("../utils/pricebookJobs");
const { normalizeCsoCode } = require("../utils/csoPricebookPush");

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
  GVM_ACCOUNT_NAME_TAKEN: "GVM already has accounts with that name and the next numbers. Choose another name.",
  GVM_ACCOUNT_NOT_CONFIRMED: "GVM did not show the new account after saving. Check GVM, then retry.",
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
  const checkCards = deps.checkFleetCards || ((numbers) => gvm().checkFleetCards(numbers));
  const ensureAccount = deps.ensureGvmAccount || ((input) => gvm().ensureGvmAccount(input));
  const listStations =
    deps.listStations ||
    (async () => {
      const Location = require("../models/Location");
      const rows = await Location.find({ csoCode: { $exists: true, $ne: "" } }, { stationName: 1, csoCode: 1, _id: 0 })
        .sort({ stationName: 1 })
        .lean();
      return rows.map((r) => ({ stationName: r.stationName, csoCode: String(r.csoCode) }));
    });
  const jobs =
    deps.pricebookJobs ||
    createPricebookJobs({
      push: (input) => require("../utils/csoPricebookPush").pushPricebook(input),
    });

  // One browser at a time: GVM shares a single session.
  let queue = Promise.resolve();
  const inTurn = (work) => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  const failed = (res, error) => {
    const message = error.code === "GVM_CARD_REFUSED" ? `GVM refused to create the card: ${error.gvmMessage || "no reason given"}` : MESSAGES[error.code];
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

  // The sites Hub knows, with their CStoreOffice codes (from the site settings).
  router.get("/stations", async (req, res) => {
    try {
      return res.json({ ok: true, stations: await listStations() });
    } catch (error) {
      console.error("[gvm-fleet] stations:", error.message);
      return res.status(500).json({ error: "The site list could not be read.", code: "stations_failed" });
    }
  });

  // Starts the price book push for a site and answers at once; it runs 2 to 10 minutes.
  // body: { csoCode }
  router.post("/pricebook", (req, res) => {
    let csoCode;
    try {
      csoCode = normalizeCsoCode(req.body?.csoCode);
    } catch (error) {
      return res.status(400).json({ error: error.message, code: "invalid_input" });
    }
    return res.status(202).json({ ok: true, job: jobs.view(jobs.start(csoCode)) });
  });

  router.get("/pricebook/:id", (req, res) => {
    const job = jobs.get(String(req.params.id));
    if (!job) return res.status(404).json({ error: "Unknown push.", code: "unknown_job" });
    return res.json({ ok: true, job: jobs.view(job) });
  });

  // Creates the GVM account unless one with that name exists. Tag and Name are the same; code is optional.
  // With numbered: true it always creates a NEW account, adding 2, 3 ... to the name when it is taken,
  // and answers with the name it used.
  // body: { name, code?, numbered? }
  router.post("/accounts", async (req, res) => {
    const name = String(req.body?.name || "").trim();
    const code = String(req.body?.code ?? "").trim();
    if (!name || name.length > 100 || (code && !/^\d{1,10}$/.test(code))) {
      return res.status(400).json({ error: "An account name is required, and the code must be a number.", code: "invalid_input" });
    }
    try {
      return res.json({ ok: true, ...(await inTurn(() => ensureAccount({ name, code, numbered: req.body?.numbered === true }))) });
    } catch (error) {
      return failed(res, error);
    }
  });

  // Where each card is today, without changing anything. body: { cardNumbers: ["7776..."] }
  router.post("/cards/check", async (req, res) => {
    const numbers = Array.isArray(req.body?.cardNumbers) ? req.body.cardNumbers.map((n) => String(n).trim()) : [];
    if (!numbers.length || numbers.length > 50 || numbers.some((n) => !/^\d{16}$/.test(n)) || new Set(numbers).size !== numbers.length) {
      return res.status(400).json({ error: "Send 1 to 50 different 16-digit card numbers.", code: "invalid_input" });
    }
    try {
      return res.json({ ok: true, cards: await inTurn(() => checkCards(numbers)) });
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
