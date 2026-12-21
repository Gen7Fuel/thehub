const fs = require("fs");

const CSO_LOGIN_URL = "https://03.cstoreoffice.com";
const pageUrl = (csoCode) =>
  `https://03.cstoreoffice.com/Alerts/CashRegister/PLUBatchManager/index.php?Station=${encodeURIComponent(csoCode)}`;

class PricebookError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = "PricebookError";
    this.code = code;
  }
}

const normalizeCsoCode = (value) => {
  const code = String(value ?? "").trim();
  if (!/^\d{3,8}$/.test(code)) throw new PricebookError("invalid_input", "csoCode must be the site's numeric CStoreOffice code");
  return code;
};

async function defaultLaunch() {
  const { chromium } = require("playwright-extra");
  chromium.use(require("puppeteer-extra-plugin-stealth")());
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The page's "Status of the process" box, e.g.
//   Last Status: Update ok 12/21/26 11:15 AM (Local Time ...)  Current Status: Idle
// while a push runs: "Update started ..." and "Current Status: started".
async function readStatus(page) {
  const body = String(await page.innerText("body")).replace(/\s+/g, " ");
  const match = /Last Status:\s*(.*?)\s*Current Status:\s*(\S+)/i.exec(body);
  return {
    last: match ? match[1].trim() : "",
    current: match ? match[2].trim() : "",
    inProgress: /CR update is in progress/i.test(body),
  };
}

/**
 * Waits for CStoreOffice to finish a push that was just started, and succeeds only when it
 * reports "Update ok". Each look loads the page fresh: the page's own status box flickers
 * ("Check...", "started", "Idle") and the page navigates by itself right after Accept.
 * @param {object} page
 * @param {{url: string, before?: {last: string}, pollMs?: number, startMs?: number, maxMs?: number, wait?: Function, now?: Function}} options
 */
async function waitForPush(page, options = {}) {
  const { url, before = { last: "" }, pollMs = 15000, startMs = 120000, maxMs = 30 * 60 * 1000, wait = sleep, now = Date.now } = options;
  const t0 = now();
  // A load can be cut off by the page's own navigation or a slow answer: try again a few times.
  const look = async () => {
    let failure;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
        await page.locator("#acceptBtn").waitFor({ state: "attached", timeout: 60000 });
        await wait(6000);
        return await readStatus(page);
      } catch (error) {
        failure = error;
        if (now() - t0 > maxMs) break;
        await wait(5000);
      }
    }
    throw new PricebookError("page_unreadable", "The CStoreOffice page could not be read");
  };

  // First CStoreOffice has to show that it took the push: a running update, or a new result.
  let status = await look();
  const begun = (st) => st.inProgress || /started/i.test(st.current) || (st.last !== "" && st.last !== before.last);
  while (!begun(status)) {
    if (now() - t0 > startMs) throw new PricebookError("not_started", "CStoreOffice did not start the push");
    await wait(pollMs);
    status = await look();
  }

  // Then it runs until the current status is no longer "started".
  while (status.inProgress || /started/i.test(status.current)) {
    if (now() - t0 > maxMs) throw new PricebookError("timeout", "The push did not finish in time");
    await wait(pollMs);
    status = await look();
  }
  if (!/^Update ok/i.test(status.last)) throw new PricebookError("push_not_ok", "CStoreOffice did not report the push as ok");
  return status;
}

/**
 * Opens the site's Cash Register Updates Manager in CStoreOffice and clicks
 * "Accept Changes", which pushes the price book to the site's registers.
 *
 * When CStoreOffice warns that promotions use items that are not on the cash
 * register yet, the warning's "Continue" button is clicked (the owner decided
 * a promotion may work incorrectly until fixed; the push must still go ahead).
 *
 * Resolves with { warned, pushed } once CStoreOffice reports the push as ok. `pushed` is false
 * when nothing was waiting to be pushed. `deps.waitDone` replaces the wait (for tests).
 *
 * @param {{csoCode: string|number}} rawInput
 * @param {{launch?: Function, env?: object, waitDone?: Function}} [deps]
 */
async function pushPricebook(rawInput, deps = {}) {
  const csoCode = normalizeCsoCode(rawInput?.csoCode);
  const env = deps.env || process.env;
  if (!env.PETROSOFT_USERNAME || !env.PETROSOFT_PASSWORD) {
    throw new PricebookError("not_configured", "CStoreOffice credentials are not configured");
  }
  const launch = deps.launch || defaultLaunch;
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(60000);

    await page.goto(CSO_LOGIN_URL, { waitUntil: "networkidle", timeout: 60000 });
    try {
      await page.waitForSelector("#username", { state: "visible", timeout: 15000 });
    } catch {
      throw new PricebookError("login_failed", "CStoreOffice login page did not load");
    }
    await page.fill("#username", env.PETROSOFT_USERNAME);
    await page.fill("#password", env.PETROSOFT_PASSWORD);
    await page.click("#kc-login");
    await page.waitForLoadState("networkidle");

    // The page keeps loading ads and chat widgets, so wait for the button, not for idle.
    await page.goto(pageUrl(csoCode), { waitUntil: "domcontentloaded", timeout: 90000 });
    const accept = page.locator("#acceptBtn");
    try {
      await accept.waitFor({ state: "visible", timeout: 60000 });
    } catch {
      throw new PricebookError("page_not_ready", "The Accept Changes button did not appear");
    }
    // The button works only after the page's own scripts have run.
    await page.waitForTimeout(6000);
    const before = await readStatus(page);
    await accept.click();

    // CStoreOffice asks up to two things first. A warning about promotions that use items not on the
    // register has "Continue" (the owner decided to go on), then the "Price Change Process" reminder
    // has "Done", which is what starts the push. Staff print the shelf tags and form themselves.
    let warned = false;
    let started = false;
    const step = page.getByRole("button", { name: /^(Continue|Done)$/ });
    for (let i = 0; i < 3 && !started; i += 1) {
      const button = step.first();
      try {
        await button.waitFor({ state: "visible", timeout: 8000 });
      } catch {
        break;
      }
      const label = String(await button.innerText()).trim();
      if (label === "Continue") warned = true;
      await button.click();
      if (label === "Done") started = true;
    }
    // Nothing to confirm means there was nothing pending to push.
    if (!started) return { warned, pushed: false };

    await (deps.waitDone || waitForPush)(page, { url: pageUrl(csoCode), before });
    return { warned, pushed: true };
  } finally {
    await browser.close().catch(() => {});
  }
}

module.exports = { pushPricebook, waitForPush, readStatus, normalizeCsoCode, PricebookError };
