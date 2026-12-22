// Creates new fleet cards in GVM Unifi, with their PIN, and lists GVM's accounts. Used when Desk
// approves a Fleet Application. Every read is a separate step so "GVM shows it" is never confused
// with "unsure", and everything is safe to repeat: an existing card is checked, never added twice.

const { withGvmPage, openCardList, openCard, statusError } = require('./gvmCardStatusScraper');

const WAIT = 15000;
const CARD_NO = /^Card (?:No\.?|Number)\s*\*?$/i;
const FULL_NAME = /^Full Name\s*\*?$/i;
const PIN = /^Pin\s*\*?$/i;
const CARD_TYPE = 'Single';
const CUT = /\s*(\.\.\.|…)$/;

const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

/**
 * Filters the card list to one number and reports what GVM shows.
 * Returns { exists: false } only when GVM clearly shows an empty result; anything unclear throws,
 * because "could not tell" must never be treated as "the card is not there".
 */
async function readCardOnPage(page, cardNumber) {
  await openCardList(page);
  const headers = page.locator('thead');
  const filter = headers.getByRole('textbox', { name: CARD_NO }).or(headers.getByPlaceholder(CARD_NO));
  await filter.fill(cardNumber, { timeout: WAIT });
  await filter.press('Enter');

  const outcome = await page.waitForFunction((number) => {
    const rows = [...document.querySelectorAll('tbody tr')].filter((row) => row.getClientRects().length);
    const text = document.body.innerText;
    const matching = rows.filter((row) => [...row.cells].some((cell) => cell.textContent.trim() === number));
    if (rows.length === 1 && matching.length === 1 && /\b1\s*[-–]\s*1\s+of\s+1\b/i.test(text)) return 'found';
    if (/\b0\s*[-–]\s*0\s+of\s+0\b|no matching records|no records/i.test(text) && !matching.length) return 'empty';
    return false;
  }, cardNumber, { timeout: WAIT }).then((handle) => handle.jsonValue()).catch(() => null);

  if (outcome === 'empty') return { exists: false };
  if (outcome !== 'found') throw statusError('GVM_CARD_LIST_UNCLEAR');

  // Same column layout the card sync reads: account, card number, full name, type, status.
  const cells = await page.locator('tbody tr').first().locator('td').allInnerTexts();
  const column = cells.findIndex((cell) => cell.trim() === cardNumber);
  if (column < 0) throw statusError('GVM_CARD_LIST_UNCLEAR');
  const status = clean(cells[column + 3]).toLowerCase();
  if (status !== 'active' && status !== 'not active') throw statusError('GVM_CARD_LIST_UNCLEAR');
  return {
    exists: true,
    accountName: clean(cells[column - 1]),
    fullName: clean(cells[column + 1]),
    active: status === 'active',
  };
}

// GVM draws only the rows in view, so a long list must be scrolled in steps smaller than the window,
// waiting for the rows to draw. Returns true when the bottom was reached.
async function scrollList(page, popover) {
  const atBottom = await popover.evaluate((el) => {
    // The list that scrolls is the one taller than its window (its class is "mud-list-extended").
    const list = [el, ...el.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 5) || el;
    const before = list.scrollTop;
    list.scrollTop += Math.max(100, Math.floor((list.clientHeight || 300) * 0.6));
    return list.scrollTop === before || list.scrollTop + list.clientHeight >= list.scrollHeight - 2;
  });
  await page.waitForTimeout(300);
  return atBottom;
}

async function pickFromList(page, dialog, label, optionText, { scroll = false } = {}) {
  const control = dialog.locator('.mud-input-control').filter({
    has: page.locator('label', { hasText: new RegExp(`^\\s*${label}`) }),
  }).first();
  await control.click({ timeout: WAIT });
  const popover = page.locator('.mud-popover-open').last();
  await popover.waitFor({ timeout: WAIT });
  const option = popover.locator('.mud-list-item, [role="option"], li').filter({
    hasText: new RegExp(`^\\s*${optionText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i'),
  });
  let bottomChecks = 0;
  for (let attempt = 0; attempt < (scroll ? 120 : 1); attempt++) {
    if (await option.count()) {
      await option.first().click({ timeout: WAIT });
      return;
    }
    if (!scroll) break;
    // At the bottom, look once more after the last rows have drawn, then give up.
    if (await scrollList(page, popover)) bottomChecks += 1;
    if (bottomChecks > 2) break;
  }
  await page.keyboard.press('Escape').catch(() => {});
  throw statusError(label === 'Account' ? 'GVM_ACCOUNT_NOT_FOUND' : 'GVM_OPTION_NOT_FOUND');
}

/**
 * Fills GVM's New card form and saves it. With `dryRun` it fills and reads the form back, then closes it
 * without saving (used to check the form safely).
 * @returns {Promise<{filled: object}|{saved: true}>}
 */
async function addCardOnPage(page, input, { beforeSave = async () => {}, dryRun = false } = {}) {
  const { fleetCardNumber, accountName, driverName, active } = input;

  // Never add a duplicate: if GVM already lists the number there is nothing to create.
  if ((await readCardOnPage(page, fleetCardNumber)).exists) throw statusError('GVM_CARD_ALREADY_EXISTS');
  // GVM's page can redraw while it is being filled and wipe a field. Nothing is saved at this point,
  // so a form that does not read back as asked is closed and filled again (up to 3 times).
  let dialog;
  let filled;
  for (let attempt = 1; ; attempt++) {
    await openCardList(page);
    await page.getByRole('button', { name: 'New', exact: true }).click({ timeout: WAIT });
    dialog = page.locator('.mud-dialog:visible, [role="dialog"]:visible');
    await dialog.waitFor({ timeout: WAIT });

    await pickFromList(page, dialog, 'Account', accountName, { scroll: true });
    await dialog.getByLabel(FULL_NAME).fill(driverName, { timeout: WAIT });
    await pickFromList(page, dialog, 'Type', CARD_TYPE);
    await dialog.getByLabel(CARD_NO).fill(fleetCardNumber, { timeout: WAIT });
    const box = dialog.getByRole('checkbox', { name: 'Active', exact: true });
    await box.setChecked(Boolean(active), { timeout: WAIT });

    // Read the form back before Save: what is about to be saved must be what was asked for.
    filled = {
      cardNumber: clean(await dialog.getByLabel(CARD_NO).inputValue()),
      fullName: clean(await dialog.getByLabel(FULL_NAME).inputValue()),
      active: await box.isChecked(),
      accountShown: clean(await dialog.locator('.mud-input-control').filter({
        has: page.locator('label', { hasText: /^\s*Account/ }),
      }).first().innerText()),
    };
    const wrong = [
      filled.cardNumber !== fleetCardNumber && 'cardNumber',
      filled.fullName !== clean(driverName) && 'fullName',
      filled.active !== Boolean(active) && 'active',
      !filled.accountShown.toLowerCase().includes(clean(accountName).toLowerCase()) && 'account',
    ].filter(Boolean);
    if (!wrong.length) break;
    console.error('[gvm-fleet] form did not read back as asked (attempt ' + attempt + '): ' + wrong.join(', '));
    if (attempt >= 3) throw statusError('GVM_FORM_MISMATCH');
    await dialog.getByRole('button', { name: 'Close' }).first().click({ timeout: WAIT }).catch(() => {});
    await page.waitForTimeout(1000);
  }

  if (dryRun) {
    await dialog.getByRole('button', { name: 'Close' }).first().click().catch(() => {});
    return { filled };
  }

  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await save.waitFor({ timeout: WAIT });
  // Persist the attempt before Save. From here on an interrupted worker may only re-read.
  await beforeSave();
  let refusal = '';
  try {
    await save.click({ timeout: WAIT });
    // GVM refuses a save with a short message ("Create Failed, ...") and leaves the window open.
    for (let waited = 0; waited < WAIT && !refusal; waited += 300) {
      if (!(await dialog.isVisible().catch(() => false))) break;
      const notes = await page.locator('.mud-snackbar, .mud-alert').allInnerTexts().catch(() => []);
      refusal = notes.map(clean).find((t) => /Create Failed|Failed/i.test(t)) || '';
      await page.waitForTimeout(300);
    }
  } catch {
    // A timeout after the click may still have saved. The caller reads back; it never clicks Save again.
  }
  if (refusal) throw Object.assign(statusError('GVM_CARD_REFUSED'), { gvmMessage: refusal.replace(/^\W*(?:error|warning)\s*/i, '').slice(0, 200) });
  return { saved: true };
}

// GVM's account column may be cut off ("Some Long Acc...").
function sameAccount(shown, wanted) {
  if (same(shown, wanted)) return true;
  return CUT.test(clean(shown)) && clean(wanted).toLowerCase().startsWith(clean(shown).replace(CUT, '').toLowerCase());
}

// The PIN is only on the card's edit window, not on the New one.
async function ensurePinOnPage(page, cardNumber) {
  const pin = cardNumber.slice(-4);
  await openCardList(page);
  let { dialog, verifyIdentity } = await openCard(page, cardNumber);
  const field = dialog.getByLabel(PIN);
  if (clean(await field.inputValue({ timeout: WAIT })) === pin) return;

  await field.fill(pin, { timeout: WAIT });
  await verifyIdentity();
  if (clean(await field.inputValue()) !== pin) throw statusError('GVM_FORM_MISMATCH');
  try {
    await dialog.getByRole('button', { name: 'Update', exact: true }).click({ timeout: WAIT });
    await dialog.waitFor({ state: 'hidden', timeout: WAIT });
  } catch {
    // It may still have saved. The read-back below decides.
  }

  await openCardList(page);
  ({ dialog } = await openCard(page, cardNumber));
  if (clean(await dialog.getByLabel(PIN).inputValue({ timeout: WAIT })) !== pin) throw statusError('GVM_PIN_NOT_SAVED');
}

async function ensureCardOnPage(page, { cardNumber, accountName, driverName }) {
  await openCardList(page);
  let seen = await readCardOnPage(page, cardNumber);
  const alreadyExisted = seen.exists;
  if (!seen.exists) {
    await addCardOnPage(page, { fleetCardNumber: cardNumber, accountName, driverName, active: true });
    await openCardList(page);
    seen = await readCardOnPage(page, cardNumber);
    if (!seen.exists) throw statusError('GVM_CARD_NOT_CONFIRMED');
  }
  // Never touch a card that belongs to someone else.
  if (!sameAccount(seen.accountName, accountName)) throw statusError('GVM_CARD_OTHER_ACCOUNT');
  await ensurePinOnPage(page, cardNumber);
  return { alreadyExisted };
}

// The account names offered by the New card window. Nothing is saved.
async function listAccountsOnPage(page) {
  await openCardList(page);
  await page.getByRole('button', { name: 'New', exact: true }).click({ timeout: WAIT });
  const dialog = page.locator('.mud-dialog:visible, [role="dialog"]:visible');
  await dialog.waitFor({ timeout: WAIT });
  await dialog.locator('.mud-input-control').filter({
    has: page.locator('label', { hasText: /^\s*Account/ }),
  }).first().click({ timeout: WAIT });
  const popover = page.locator('.mud-popover-open').last();
  await popover.waitFor({ timeout: WAIT });

  const names = new Set();
  let bottomChecks = 0;
  for (let attempt = 0; attempt < 400 && bottomChecks <= 2; attempt++) {
    for (const text of await popover.locator('.mud-list-item, [role="option"], li').allInnerTexts()) {
      if (clean(text)) names.add(clean(text));
    }
    if (await scrollList(page, popover)) bottomChecks += 1;
  }
  await page.keyboard.press('Escape').catch(() => {});
  await dialog.getByRole('button', { name: 'Close' }).first().click({ timeout: WAIT }).catch(() => {});
  if (!names.size) throw statusError('GVM_ACCOUNT_LIST_UNCLEAR');
  return [...names].sort((a, b) => a.localeCompare(b));
}

const ACCOUNTS_URL = 'https://live.gvmunifi.com/accounts';

// The card list cuts long account names ("Some Long Acc..."). The card's own window shows the full name.
async function fullAccountName(page, cardNumber, shown) {
  if (!CUT.test(clean(shown))) return clean(shown);
  try {
    const { dialog } = await openCard(page, cardNumber);
    const text = clean(await dialog.locator('.mud-input-control').filter({
      has: page.locator('label', { hasText: /^\s*Account/ }),
    }).first().innerText({ timeout: WAIT }));
    await dialog.getByRole('button', { name: 'Close' }).first().click({ timeout: WAIT }).catch(() => {});
    const name = text.replace(/\s*Account\s*\*?$/i, '').trim();
    return name && sameAccount(shown, name) ? name : clean(shown);
  } catch {
    return clean(shown);
  }
}

/**
 * Looks up several cards in one GVM session. Nothing is changed.
 * @returns {Promise<Array<{cardNumber: string, exists: boolean, accountName?: string, active?: boolean}>>}
 */
async function checkCardsOnPage(page, cardNumbers) {
  const results = [];
  for (const cardNumber of cardNumbers) {
    await openCardList(page);
    const seen = await readCardOnPage(page, cardNumber);
    if (!seen.exists) {
      results.push({ cardNumber, exists: false });
      continue;
    }
    results.push({ cardNumber, exists: true, accountName: await fullAccountName(page, cardNumber, seen.accountName), active: seen.active });
  }
  return results;
}

const pagerText = (page) => page.evaluate(() => (document.body.innerText.match(/\d+\s*[-–]\s*\d+\s+of\s+\d+/) || [''])[0]);

// True when the Accounts page has an account with exactly this name.
async function accountExistsOnPage(page, name) {
  await page.goto(ACCOUNTS_URL, { waitUntil: 'networkidle', timeout: 60000 });
  await page.getByRole('button', { name: 'New', exact: true }).last().waitFor({ timeout: WAIT });
  await page.waitForTimeout(1500);
  for (let pageNumber = 0; pageNumber < 40; pageNumber++) {
    const range = await pagerText(page);
    const names = await page.$$eval('tbody tr', (rows) => rows.map((row) => [...row.cells].map((cell) => cell.textContent.trim())));
    if (names.some((cells) => cells.some((cell) => same(cell, name)))) return true;
    const next = page.getByRole('button', { name: /next page/i }).first();
    if (!(await next.count()) || (await next.isDisabled())) return false;
    await next.click({ timeout: WAIT });
    // Read the next page only once the pager shows it, or the same page could be read twice.
    await page.waitForFunction((old) => {
      const m = (document.body.innerText.match(/\d+\s*[-–]\s*\d+\s+of\s+\d+/) || [''])[0];
      return m && m !== old;
    }, range, { timeout: WAIT }).catch(() => {});
    await page.waitForTimeout(800);
  }
  throw statusError('GVM_ACCOUNT_LIST_UNCLEAR');
}

/**
 * Makes sure an account exists in GVM (Tag and Name are the same; Code is optional).
 * An account with this name is never created twice.
 * @returns {Promise<{created: boolean}>}
 */
async function ensureAccountOnPage(page, { name, code }) {
  if (await accountExistsOnPage(page, name)) return { created: false };
  return { created: (await saveNewAccount(page, { name, code })) === 'created' };
}

/**
 * Creates a NEW account. When the name is taken (GVM keeps deleted and inactive accounts too) the next
 * free "Name 2", "Name 3" ... is used. Returns the name that was really created.
 * @returns {Promise<{created: true, name: string}>}
 */
async function createNewAccountOnPage(page, { name, code }) {
  for (let n = 1; n <= 9; n++) {
    const candidate = n === 1 ? name : `${name} ${n}`;
    if (candidate.length > 100) break;
    if (await accountExistsOnPage(page, candidate)) continue;
    if ((await saveNewAccount(page, { name: candidate, code })) === 'created') return { created: true, name: candidate };
  }
  throw statusError('GVM_ACCOUNT_NAME_TAKEN');
}

// Fills and saves GVM's New account window. Answers 'created', or 'exists' when GVM says the name is taken.
async function saveNewAccount(page, { name, code }) {
  await page.getByRole('button', { name: 'New', exact: true }).last().click({ timeout: WAIT });
  const dialog = page.locator('.mud-dialog:visible, [role="dialog"]:visible');
  await dialog.waitFor({ timeout: WAIT });
  await dialog.getByLabel('Tag', { exact: true }).fill(name, { timeout: WAIT });
  await dialog.getByLabel('Name', { exact: true }).fill(name, { timeout: WAIT });
  if (code) await dialog.getByLabel('Code', { exact: true }).fill(String(code), { timeout: WAIT });
  // What is about to be saved must be what was asked for.
  if (clean(await dialog.getByLabel('Name', { exact: true }).inputValue()) !== clean(name) ||
      clean(await dialog.getByLabel('Tag', { exact: true }).inputValue()) !== clean(name)) {
    throw statusError('GVM_FORM_MISMATCH');
  }
  try {
    await dialog.getByRole('button', { name: 'Save', exact: true }).click({ timeout: WAIT });
    await dialog.waitFor({ state: 'hidden', timeout: 4000 });
  } catch {
    // It may still have saved. The read-back below decides; Save is never clicked again.
  }
  // GVM refuses a second account with the same name and says so. The list may not show that account
  // (for example an inactive one), but it is there, so it is safe to use.
  if (/Account Exists/i.test(await page.locator('body').innerText().catch(() => ''))) {
    await dialog.getByRole('button', { name: 'Close' }).first().click({ timeout: WAIT }).catch(() => {});
    return 'exists';
  }
  if (!(await accountExistsOnPage(page, name))) throw statusError('GVM_ACCOUNT_NOT_CONFIRMED');
  return 'created';
}

const ensureFleetCard = (input) => withGvmPage(input.cardNumber, (page) => ensureCardOnPage(page, input));
const listGvmAccounts = () => withGvmPage(null, listAccountsOnPage);
const checkFleetCards = (cardNumbers) => withGvmPage(null, (page) => checkCardsOnPage(page, cardNumbers));
const ensureGvmAccount = (input) => withGvmPage(null, (page) => (input.numbered ? createNewAccountOnPage(page, input) : ensureAccountOnPage(page, input)));

module.exports = { ensureFleetCard, listGvmAccounts, checkFleetCards, ensureGvmAccount, createNewAccountOnPage, checkCardsOnPage, ensureAccountOnPage, accountExistsOnPage, ensureCardOnPage, listAccountsOnPage, readCardOnPage, addCardOnPage, sameAccount };
