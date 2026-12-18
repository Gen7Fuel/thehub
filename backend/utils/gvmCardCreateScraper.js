// Adds a fleet card in GVM Unifi and reads cards back, using the same browser session handling as the
// card status change. Every read is a separate step so the caller can tell "GVM shows it" from "unsure".

const { withGvmPage, openCardList, statusError } = require('./gvmCardStatusScraper');

const WAIT = 15000;
const CARD_NO = /^Card (?:No\.?|Number)\s*\*?$/i;
const FULL_NAME = /^Full Name\s*\*?$/i;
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
  for (let attempt = 0; attempt < (scroll ? 25 : 1); attempt++) {
    if (await option.count()) {
      await option.first().click({ timeout: WAIT });
      return;
    }
    if (!scroll) break;
    await popover.evaluate((el) => {
      const list = el.querySelector('.mud-list') || el;
      list.scrollTop += list.clientHeight || 300;
    });
    await page.waitForTimeout(250);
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
  await openCardList(page);

  await page.getByRole('button', { name: 'New', exact: true }).click({ timeout: WAIT });
  const dialog = page.locator('.mud-dialog:visible, [role="dialog"]:visible');
  await dialog.waitFor({ timeout: WAIT });

  await pickFromList(page, dialog, 'Account', accountName, { scroll: true });
  await dialog.getByLabel(FULL_NAME).fill(driverName, { timeout: WAIT });
  await pickFromList(page, dialog, 'Type', CARD_TYPE);
  await dialog.getByLabel(CARD_NO).fill(fleetCardNumber, { timeout: WAIT });
  const activeBox = dialog.getByRole('checkbox', { name: 'Active', exact: true });
  await activeBox.setChecked(Boolean(active), { timeout: WAIT });

  // Read the form back before Save: what is about to be saved must be what was asked for.
  const filled = {
    cardNumber: clean(await dialog.getByLabel(CARD_NO).inputValue()),
    fullName: clean(await dialog.getByLabel(FULL_NAME).inputValue()),
    active: await activeBox.isChecked(),
    accountShown: clean(await dialog.locator('.mud-input-control').filter({
      has: page.locator('label', { hasText: /^\s*Account/ }),
    }).first().innerText()),
  };
  if (filled.cardNumber !== fleetCardNumber || filled.fullName !== clean(driverName) ||
      filled.active !== Boolean(active) || !filled.accountShown.toLowerCase().includes(clean(accountName).toLowerCase())) {
    throw statusError('GVM_FORM_MISMATCH');
  }

  if (dryRun) {
    await dialog.getByRole('button', { name: 'Close' }).first().click().catch(() => {});
    return { filled };
  }

  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await save.waitFor({ timeout: WAIT });
  // Persist the attempt before Save. From here on an interrupted worker may only re-read.
  await beforeSave();
  try {
    await save.click({ timeout: WAIT });
    await dialog.waitFor({ state: 'hidden', timeout: WAIT });
  } catch {
    // A timeout after the click may still have saved. The caller reads back; it never clicks Save again.
  }
  return { saved: true };
}

/** Adds the card, then reads it back. The read-back is the only proof the card exists. */
async function createGvmCard(input, { beforeSave } = {}) {
  return withGvmPage(input.fleetCardNumber, async (page) => {
    await addCardOnPage(page, input, { beforeSave });
    return observe(page, input);
  });
}

async function readGvmCard(input) {
  return withGvmPage(input.fleetCardNumber, (page) => observe(page, input));
}

// A cut-off account in the list ("Some Long Acc...") is replaced by the full name that was selected.
async function observe(page, input) {
  const seen = await readCardOnPage(page, input.fleetCardNumber);
  if (!seen.exists) return seen;
  if (CUT.test(seen.accountName) &&
      clean(input.accountName).toLowerCase().startsWith(seen.accountName.replace(CUT, '').toLowerCase())) {
    return { ...seen, accountName: clean(input.accountName) };
  }
  return seen;
}

module.exports = { createGvmCard, readGvmCard, readCardOnPage, addCardOnPage, same };
