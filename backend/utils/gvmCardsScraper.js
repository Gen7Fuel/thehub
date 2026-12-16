/**
 * Reads every card from GVM Unifi's Cards page (https://live.gvmunifi.com/cards). Read-only: it only changes the page
 * size and moves between pages. Reuses the stored GVM session and the existing automated login when it has expired.
 */
const { chromium } = require("playwright-extra");
const stealth = require("puppeteer-extra-plugin-stealth")();
const fs = require("fs");
const GvmSession = require("../models/GvmSession");
const { resolveAccountNames } = require("./gvmCardSync");
const { runAutoLogin, GVM_BASE_URL } = require("./gvmLoginScrapper");

chromium.use(stealth);

const GVM_CARDS_URL = `${GVM_BASE_URL}/cards`;
const PAGE_SIZE = "500";
const MAX_PAGES = 200;

// "1-50 of 463"
const parsePager = (text) => {
  const match = /([\d,]+)\s*[-–]\s*([\d,]+)\s+of\s+([\d,]+)/i.exec(text || "");
  if (!match) return null;
  const [start, end, total] = match.slice(1).map((value) => Number(value.replace(/,/g, "")));
  return { start, end, total };
};

// Runs in the page. The card column is found from the rows that hold exactly 16 digits; the account is the cell before
// it, the full name, type and status are the three after it. A row with an unusual card number still counts when its
// status cell reads Active or Not Active, so that it is reported for review instead of breaking the page count.
const extractRows = () => {
  const text = (cell) => (cell?.textContent || "").replace(/\s+/g, " ").trim();
  const full = (cell) => {
    const title = cell?.getAttribute("title") || cell?.querySelector("[title]")?.getAttribute("title") || "";
    const shown = text(cell);
    return title && (/(\.\.\.|…)$/.test(shown) || title.length > shown.length) ? title.trim() : shown;
  };
  const all = Array.from(document.querySelectorAll('tr, [role="row"]'))
    .map((row) => Array.from(row.querySelectorAll(':scope > td, :scope > [role="cell"], :scope > [role="gridcell"]')));
  const sample = all.find((cells) => cells.findIndex((cell) => /^\d{16}$/.test(text(cell))) >= 1);
  if (!sample) return [];
  const column = sample.findIndex((cell) => /^\d{16}$/.test(text(cell)));
  return all
    .filter((cells) => cells.length >= column + 4
      && (/^\d{16}$/.test(text(cells[column])) || /^(not )?active$/i.test(text(cells[column + 3]))))
    .map((cells) => ({
      accountName: full(cells[column - 1]),
      cardNumber: text(cells[column]),
      fullName: full(cells[column + 1]),
      type: text(cells[column + 2]),
      status: text(cells[column + 3]),
    }));
};

// Runs in the page when a page never settles: shapes only (digits shown as 9, letters as a), never values.
const describeRows = () => Array.from(document.querySelectorAll('tr, [role="row"]'))
  .map((row) => Array.from(row.querySelectorAll(':scope > td, :scope > [role="cell"], :scope > [role="gridcell"]'))
    .map((cell) => (cell.textContent || "").trim().replace(/\d/g, "9").replace(/[A-Za-z]/g, "a").slice(0, 20)))
  .filter((cells) => cells.length && !cells.some((cell) => /^9{16}$/.test(cell)))
  .slice(0, 6);

async function readPager(page) {
  const body = await page.locator("body").innerText();
  return parsePager(body);
}

async function waitForPager(page, predicate, what, previousCardNumbers = new Set()) {
  const deadline = Date.now() + 30000;
  let seen = null;
  let counted = null;
  let repeated = null;
  while (Date.now() < deadline) {
    seen = await readPager(page);
    if (seen && predicate(seen)) {
      // the caption can update a moment before the rows do
      const rows = await page.evaluate(extractRows);
      counted = rows.length;
      repeated = rows.filter((row) => previousCardNumbers.has(row.cardNumber)).length;
      if (rows.length === seen.end - seen.start + 1 && repeated === 0) {
        return { pager: seen, rows };
      }
    }
    await page.waitForTimeout(500);
  }
  const others = await page.evaluate(describeRows).catch(() => null);
  throw new Error(`DOM_ELEMENT_MISSING: timed out waiting for ${what} on the cards page. `
    + `Caption: ${seen ? `${seen.start}-${seen.end} of ${seen.total}` : "none"}; card rows counted: ${counted ?? "not counted"}; repeated: ${repeated ?? "not counted"}; `
    + `other rows: ${JSON.stringify(others)}`);
}

async function selectPageSize(page, first) {
  if (first.pager.total <= first.rows.length) return first;
  // the page-size control sits next to the "1-50 of N" caption and shows the current size
  const control = page
    .locator('.mud-table-pagination-select, .mud-table-pagination .mud-select, [aria-label*="per page" i]')
    .first();
  await control.click({ timeout: 10000 });
  const option = page
    .locator('.mud-popover-open .mud-list-item, [role="option"], [role="listbox"] li')
    .filter({ hasText: new RegExp(`^\\s*${PAGE_SIZE}\\s*$`) })
    .first();
  await option.click({ timeout: 10000 });
  return waitForPager(page, (p) => p.start === 1 && p.end === Math.min(Number(PAGE_SIZE), p.total), `${PAGE_SIZE} rows per page`);
}

async function collectAllPages(page, { keepPageSize = false } = {}) {
  let current = await waitForPager(page, (p) => p.start === 1, "the first page of cards");
  if (!keepPageSize) {
    try {
      current = await selectPageSize(page, current);
    } catch (error) {
      // paging works at any size; a changed page-size control must not stop the read
      console.warn(`[GVM Cards] Could not select ${PAGE_SIZE} rows per page; continuing with the default:`, error.message.split("\n")[0]);
      current = await waitForPager(page, (p) => p.start === 1, "the first page of cards");
    }
  }

  const cards = [...current.rows];
  const cardNumbers = new Set(cards.map((row) => row.cardNumber));
  const total = current.pager.total;
  let pages = 1;
  while (current.pager.end < total) {
    if (++pages > MAX_PAGES) throw new Error("GVM_READ_INCOMPLETE: too many pages.");
    const next = page.locator('button[aria-label="Next page"]').first();
    if (await next.isDisabled()) break;
    const previousEnd = current.pager.end;
    await next.scrollIntoViewIfNeeded?.();
    await next.click();
    current = await waitForPager(page, (p) => p.start === previousEnd + 1, `the page after row ${previousEnd}`, cardNumbers);
    if (current.pager.total !== total) throw new Error("GVM_READ_INCOMPLETE: the card list changed while it was being read.");
    cards.push(...current.rows);
    for (const row of current.rows) cardNumbers.add(row.cardNumber);
  }

  // never hand a partial list to the sync
  if (cards.length !== total) throw new Error(`GVM_READ_INCOMPLETE: read ${cards.length} of ${total} cards.`);
  return { cards, total, pages };
}

// Full account names from the Account filter (the card list shortens them). It only opens the list, may type the
// visible start of a cut-off name into it, and closes it. Returns [] and logs the page structure if it cannot be read.
// plain MudBlazor lists use "mud-list-item", the extended select used by GVM uses "mud-list-item-extended"
const OPTION = '.mud-popover-open [class*="mud-list-item"], .mud-popover-open [role="option"], [role="listbox"] [role="option"]';

// the Account box is the first filter above the table; try the most specific description first
const accountControls = (page) => [
  page.locator(".mud-input-control").filter({ has: page.locator("label", { hasText: /^\s*Account\s*$/ }) }),
  page.locator(".mud-select, .mud-autocomplete, .mud-input-control").filter({ hasText: /^\s*Account\s*$/ }),
  page.locator('input[placeholder="Account" i]:visible, input[aria-label="Account" i]:visible'),
  page.locator(".mud-input-control, .mud-select, .mud-autocomplete").filter({ has: page.locator('[placeholder="Account" i], [aria-label="Account" i]') }),
  page.getByText("Account", { exact: true }),
  page.locator(".mud-input-control:visible"),
];

async function openAccountList(page, attempts) {
  for (const [index, candidate] of accountControls(page).entries()) {
    const control = candidate.first();
    try {
      await control.click({ timeout: 3000 });
      await page.locator(OPTION).first().waitFor({ state: "visible", timeout: 3000 });
      return control;
    } catch (error) {
      attempts.push({ way: index + 1, found: await candidate.count().catch(() => 0), error: error.message.split("\n")[0].slice(0, 80),
        opened: await page.evaluate(describePopover).catch(() => null) });
      await page.keyboard.press("Escape").catch(() => {});
    }
  }
  return null;
}

async function collectOptions(page, names) {
  const options = page.locator(OPTION);
  for (let round = 0, quiet = 0; round < 100 && quiet < 2; round++) {
    const before = names.size;
    for (const text of await options.allTextContents()) {
      const name = text.replace(/\s+/g, " ").trim();
      if (name) names.add(name);
    }
    quiet = names.size === before ? quiet + 1 : 0;
    if (await options.count()) await options.last().scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(200);
  }
}

// Run in the page, for fixing the selectors: labels, placeholders and class names only, never typed values or names.
const describeFilters = () => Array.from(document.querySelectorAll(".mud-input-control")).slice(0, 8).map((node) => ({
  label: node.querySelector("label")?.textContent.trim() ?? null,
  placeholder: node.querySelector("input")?.getAttribute("placeholder") ?? null,
  input: node.querySelector("input")?.getAttribute("type") ?? null,
  kind: Array.from(node.classList).filter((name) => /select|autocomplete|extended/.test(name)).join(" "),
}));
const describePopover = () => {
  const nodes = Array.from(document.querySelectorAll(".mud-popover-open, .mud-popover-open *"));
  return { elements: nodes.length, classes: [...new Set(nodes.flatMap((node) => Array.from(node.classList)))].slice(0, 30) };
};

async function readAccountNames(page, cards = []) {
  const names = new Set();
  const attempts = [];
  try {
    const control = await openAccountList(page, attempts);
    if (!control) throw new Error("no way of opening it showed any option");
    await collectOptions(page, names);
    // a type-to-search box shows only a few names at a time: search for each name still cut off
    const input = (await control.evaluate((node) => node.tagName === "INPUT")) ? control : control.locator("input:visible").first();
    if ((await input.count()) && (await input.isEditable().catch(() => false))) {
      const cut = [...new Set(cards.map((card) => card.accountName).filter((name) => /(\.\.\.|…)$/.test(name)))];
      for (const name of cut) {
        await input.fill(name.replace(/\s*(\.\.\.|…)$/, ""));
        await page.waitForTimeout(600);
        await collectOptions(page, names);
      }
      await input.fill("");
    }
    await page.keyboard.press("Escape");
  } catch (error) {
    console.warn("[GVM Cards] Could not read the account list:", error.message.split("\n")[0]);
    const structure = await page.evaluate(describeFilters).catch(() => []);
    console.warn("[GVM Cards] Filter structure:", JSON.stringify(structure));
    console.warn("[GVM Cards] Open attempts:", JSON.stringify(attempts));
  }
  return [...names];
}

async function attemptRead({ readOnly, keepPageSize }) {
  const sessionDoc = await GvmSession.findOne({ key: "production_session" });
  if (!sessionDoc || !sessionDoc.stateData) {
    throw new Error("AUTHENTICATION_EXPIRED: No GVM session found in the database.");
  }
  const systemChromiumPath = fs.existsSync("/usr/bin/chromium-browser")
    ? "/usr/bin/chromium-browser"
    : fs.existsSync("/usr/bin/chromium")
      ? "/usr/bin/chromium"
      : undefined;
  const browser = await chromium.launch({
    headless: true,
    executablePath: systemChromiumPath,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-blink-features=AutomationControlled"],
  });
  try {
    const context = await browser.newContext({
      storageState: sessionDoc.stateData,
      viewport: { width: 1400, height: 1000 },
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    });
    const page = await context.newPage();
    await page.goto(GVM_CARDS_URL, { waitUntil: "networkidle", timeout: 60000 });
    const loginInputExists = await page.locator('input[type="password"]').isVisible().catch(() => false);
    if (page.url().includes("login") || page.url().replace(/\/$/, "") === GVM_BASE_URL || loginInputExists) {
      throw new Error("AUTHENTICATION_EXPIRED: Your GVM Unifi session has expired or been revoked. Redirected to login.");
    }
    const currentUrl = new URL(page.url());
    const cardsUrl = new URL(GVM_CARDS_URL);
    if (currentUrl.origin !== cardsUrl.origin || currentUrl.pathname.replace(/\/$/, "") !== cardsUrl.pathname ||
        currentUrl.search || currentUrl.hash) {
      throw new Error("GVM_READ_INCOMPLETE: the browser did not open the default Cards page.");
    }
    const result = await collectAllPages(page, { keepPageSize });
    const accountNames = await readAccountNames(page, result.cards);
    result.accountNames = accountNames.length;
    result.cards = resolveAccountNames(result.cards, accountNames);
    if (!readOnly) {
      await GvmSession.findOneAndUpdate(
        { key: "production_session" },
        { stateData: await context.storageState(), updatedAt: new Date() },
        { upsert: true },
      );
    }
    return result;
  } finally {
    await browser.close();
  }
}

/** Reads all cards, logging in again if needed. Throws rather than return an incomplete list. */
async function readGvmCards({ readOnly = false } = {}) {
  const MAX_ATTEMPTS = 3;
  let useDefaultPageSize = false;
  for (let attempt = 1; ; attempt++) {
    try {
      return await attemptRead({ readOnly, keepPageSize: useDefaultPageSize });
    } catch (error) {
      console.warn(`[GVM Cards] Attempt ${attempt}/${MAX_ATTEMPTS} failed: ${error.message.split("\n")[0]}`);
      if (attempt >= MAX_ATTEMPTS) throw error;
      if (error.message.includes("AUTHENTICATION_EXPIRED")) {
        if (readOnly) throw error;
        await runAutoLogin(attempt);
      } else {
        // Pagination may fail at one size and work with the other in a fresh context.
        useDefaultPageSize = !useDefaultPageSize;
      }
    }
  }
}

module.exports = { readGvmCards, collectAllPages, parsePager, extractRows, GVM_CARDS_URL };
