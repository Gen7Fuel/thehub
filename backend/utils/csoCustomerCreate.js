const fs = require("fs");

const CSO_LOGIN_URL = "https://03.cstoreoffice.com";
const CSO_ADD_CUSTOMER_URL =
  "https://03.cstoreoffice.com/app.php/accounting/lists/customers?id=0&Action=add";

class CsoCustomerError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = "CsoCustomerError";
    this.code = code;
  }
}

const clean = (v) => (typeof v === "string" ? v.trim() : "");

/**
 * Validates and normalises the request. Throws CsoCustomerError("invalid_input").
 * `customerNumber` is the numeric part of the Sage id (C00408 -> 408).
 */
function normalizeCustomerInput(raw) {
  const input = raw && typeof raw === "object" ? raw : {};
  const value = {
    customerNumber: clean(String(input.customerNumber ?? "")),
    name: clean(input.name),
    phone: clean(input.phone),
    address: clean(input.address),
    province: clean(input.province),
    email: clean(input.email),
  };
  if (!/^[1-9]\d{0,9}$/.test(value.customerNumber)) {
    throw new CsoCustomerError("invalid_input", "customerNumber must be a positive whole number");
  }
  for (const field of ["name", "address", "province"]) {
    if (!value[field]) throw new CsoCustomerError("invalid_input", `${field} is required`);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) {
    throw new CsoCustomerError("invalid_input", "A valid email is required");
  }
  return value;
}

/**
 * CStoreOffice's State list is long and contains duplicates ("Ontario" appears
 * several times). Pick the FIRST entry whose text equals the province name
 * (case-insensitive); never a partial match such as "Canada / Ontario".
 * @param {Array<{value: string, text: string}>} options
 * @param {string} province
 * @returns {string|null} option value
 */
function pickStateValue(options, province) {
  const wanted = clean(province).toLowerCase();
  if (!wanted) return null;
  const hit = options.find(
    (o) => o.value && o.value !== "0" && clean(o.text).toLowerCase() === wanted,
  );
  return hit ? hit.value : null;
}

// Only one browser session at a time: two simultaneous saves would race on the
// same CStoreOffice account.
let queue = Promise.resolve();
function serialize(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

async function defaultLaunch() {
  const { chromium } = require("playwright-extra");
  const stealth = require("puppeteer-extra-plugin-stealth")();
  chromium.use(stealth);
  const executablePath =
    process.env.CHROMIUM_PATH ||
    (fs.existsSync("/usr/bin/chromium-browser")
      ? "/usr/bin/chromium-browser"
      : fs.existsSync("/usr/bin/chromium")
        ? "/usr/bin/chromium"
        : undefined);
  return chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });
}

/**
 * Logs in to CStoreOffice, opens the "add customer" form, fills it and clicks
 * Save&Close.
 *
 * On failure the thrown CsoCustomerError carries a code
 * (invalid_input | login_failed | unknown_province | not_saved | cso_failed)
 * and, when it could be captured, `screenshotUrl`.
 *
 * @param {object} rawInput see normalizeCustomerInput
 * @param {{launch?: Function, uploadScreenshot?: Function, env?: object}} [deps]
 */
async function createCsoCustomer(rawInput, deps = {}) {
  const input = normalizeCustomerInput(rawInput);
  const env = deps.env || process.env;
  if (!env.PETROSOFT_USERNAME || !env.PETROSOFT_PASSWORD) {
    throw new CsoCustomerError("not_configured", "CStoreOffice credentials are not configured");
  }
  const launch = deps.launch || defaultLaunch;

  return serialize(async () => {
    const browser = await launch();
    let page;
    try {
      const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
      page = await context.newPage();

      await page.goto(CSO_LOGIN_URL, { waitUntil: "networkidle", timeout: 60000 });
      try {
        await page.waitForSelector("#username", { state: "visible", timeout: 15000 });
      } catch {
        throw new CsoCustomerError("login_failed", "CStoreOffice login page did not load");
      }
      await page.fill("#username", env.PETROSOFT_USERNAME);
      await page.fill("#password", env.PETROSOFT_PASSWORD);
      await page.click("#kc-login");
      await page.waitForLoadState("networkidle");

      await page.goto(CSO_ADD_CUSTOMER_URL, { waitUntil: "networkidle", timeout: 60000 });
      const nameBox = page.locator('input[name="in[name]"]');
      try {
        await nameBox.waitFor({ state: "visible", timeout: 15000 });
      } catch {
        throw new CsoCustomerError(
          "login_failed",
          "CStoreOffice did not show the add-customer form (login may have failed)",
        );
      }

      const stateOptions = await page.$$eval('select[name="in[State]"] option', (opts) =>
        opts.map((o) => ({ value: o.value, text: o.textContent || "" })),
      );
      const stateValue = pickStateValue(stateOptions, input.province);
      if (!stateValue) {
        throw new CsoCustomerError(
          "unknown_province",
          `CStoreOffice has no State entry named "${input.province}"`,
        );
      }

      await nameBox.fill(input.name);
      if (input.phone) await page.fill('input[name="in[Phone]"]', input.phone);
      await page.fill('input[name="in[Address]"]', input.address);
      await page.selectOption('select[name="in[State]"]', stateValue);
      await page.fill('input[name="in[glaccnumber]"]', input.customerNumber);
      await page.selectOption('select[name="in[preferred_send_method_id]"]', { label: "E-mail" });
      await page.waitForSelector("#sm_email", { state: "visible", timeout: 10000 });
      await page.fill("#sm_email", input.email);

      // Save&Close. The page may close itself or navigate away when it works.
      await Promise.all([
        page.waitForLoadState("networkidle").catch(() => {}),
        page.click('button:has-text("Save&Close")'),
      ]);
      await page.waitForTimeout(1500);

      if (!page.isClosed()) {
        const stillOnAddForm = await page
          .locator('input[name="in[name]"]')
          .isVisible()
          .catch(() => false);
        if (stillOnAddForm) {
          throw new CsoCustomerError(
            "not_saved",
            "CStoreOffice stayed on the add-customer form, so the customer was probably not saved",
          );
        }
      }
      return { customerNumber: input.customerNumber };
    } catch (error) {
      const err =
        error instanceof CsoCustomerError
          ? error
          : new CsoCustomerError("cso_failed", `CStoreOffice automation failed: ${error.message}`);
      if (page && !page.isClosed() && deps.uploadScreenshot) {
        try {
          const buffer = await page.screenshot({ fullPage: true });
          err.screenshotUrl = await deps.uploadScreenshot(buffer, `cso_customer_err_${Date.now()}.png`);
        } catch (ssErr) {
          console.error("Unable to capture CStoreOffice diagnostic screenshot:", ssErr.message);
        }
      }
      throw err;
    } finally {
      await browser.close().catch(() => {});
    }
  });
}

module.exports = { createCsoCustomer, normalizeCustomerInput, pickStateValue, CsoCustomerError };
