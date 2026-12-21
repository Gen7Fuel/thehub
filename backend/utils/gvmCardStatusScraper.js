const { existsSync } = require('node:fs');

const CARDS_URL = 'https://live.gvmunifi.com/cards';
const CARD_NO = /^Card (?:No\.?|Number)\s*\*?$/i;
const WAIT = 15000;

function statusError(code) {
  return Object.assign(new Error(code), { code });
}

async function openCardList(page) {
  await page.goto(CARDS_URL, { waitUntil: 'networkidle', timeout: 60000 });
  // GVM can send an expired session to the site root instead of a login URL.
  const url = page.url();
  if (url.toLowerCase().includes('login') || url.replace(/\/$/, '') === new URL(CARDS_URL).origin ||
      await page.locator('input[type="password"]').isVisible().catch(() => false)) {
    throw statusError('GVM_AUTHENTICATION_EXPIRED');
  }
  await page.getByRole('button', { name: 'New', exact: true }).waitFor({ timeout: WAIT });
}

async function openCard(page, cardNumber) {
  const headers = page.locator('thead');
  const filter = headers.getByRole('textbox', { name: CARD_NO }).or(headers.getByPlaceholder(CARD_NO));
  await filter.fill(cardNumber, { timeout: WAIT });
  // GVM applies the column filter on Enter; leaving the field does nothing.
  await filter.press('Enter');

  // An exact cell alone is insufficient on a list that can span multiple pages.
  await page.waitForFunction(number => {
    const rows = [...document.querySelectorAll('tbody tr')].filter(row => row.getClientRects().length);
    const matchingCells = rows.flatMap(row => [...row.cells]).filter(cell => cell.textContent.trim() === number);
    return rows.length === 1 && matchingCells.length === 1 && /\b1\s*[-–]\s*1\s+of\s+1\b/i.test(document.body.innerText);
  }, cardNumber, { timeout: WAIT });

  const numberCell = page.locator('tbody tr').getByText(cardNumber, { exact: true });

  await numberCell.click({ timeout: WAIT });

  const dialog = page.locator('.mud-dialog:visible, [role="dialog"]:visible');
  const numberInput = dialog.getByLabel(CARD_NO);
  const active = dialog.getByRole('checkbox', { name: 'Active', exact: true });
  await numberInput.waitFor({ timeout: WAIT });
  const verifyIdentity = async () => {
    if ((await numberInput.inputValue()).trim() !== cardNumber) throw statusError('GVM_CARD_MISMATCH');
  };
  await verifyIdentity();
  await active.waitFor({ timeout: WAIT });
  return { dialog, active, verifyIdentity };
}

async function readStatusOnPage(page, cardNumber) {
  await openCardList(page);
  const { active } = await openCard(page, cardNumber);
  return await active.isChecked({ timeout: WAIT }) ? 'active' : 'inactive';
}

async function setStatusOnPage(page, cardNumber, desiredStatus, beforeSave) {
  const { dialog, active, verifyIdentity } = await openCard(page, cardNumber);
  const shouldBeActive = desiredStatus === 'active';
  if (await active.isChecked({ timeout: WAIT }) === shouldBeActive) return desiredStatus;

  await active.setChecked(shouldBeActive, { timeout: WAIT });
  await verifyIdentity();
  if (await active.isChecked({ timeout: WAIT }) !== shouldBeActive) throw statusError('GVM_STATUS_CONTROL_MISMATCH');
  const save = dialog.getByRole('button', { name: 'Update', exact: true });
  await save.waitFor({ timeout: WAIT });
  // Persist the attempt before dispatching Save. An interrupted worker can re-read safely.
  await beforeSave();
  try {
    await save.click({ timeout: WAIT });
    await dialog.waitFor({ state: 'hidden', timeout: WAIT });
  } catch {
    // A timeout after dispatch may still mean the save reached GVM. Read back instead of clicking again.
  }
  return readStatusOnPage(page, cardNumber);
}

async function withGvmPage(cardNumber, operation) {
  // null: the caller is not working on a particular card (listing accounts)
  if (cardNumber !== null && !/^\d{16}$/.test(cardNumber)) throw statusError('GVM_INVALID_CARD_NUMBER');
  const { chromium } = require('playwright');
  const GvmSession = require('../models/GvmSession');
  const executablePath = ['/usr/bin/chromium-browser', '/usr/bin/chromium'].find(existsSync);
  const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = await GvmSession.findOne({ key: 'production_session' });
      const context = await browser.newContext({
        storageState: session?.stateData,
        viewport: { width: 1400, height: 1000 },
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      });
      try {
        const page = await context.newPage();
        try {
          await openCardList(page);
        } catch (error) {
          if (error.code !== 'GVM_AUTHENTICATION_EXPIRED' || attempt || !process.env.GVM_EMAIL || !process.env.GVM_PASSWORD) throw error;
          await require('./gvmLoginScrapper').runAutoLogin(1);
          continue;
        }
        return await operation(page);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}

async function readGvmCardStatus(cardNumber) {
  return withGvmPage(cardNumber, async page => {
    const { active } = await openCard(page, cardNumber);
    return await active.isChecked({ timeout: WAIT }) ? 'active' : 'inactive';
  });
}

async function setGvmCardStatus(cardNumber, desiredStatus, { beforeSave }) {
  if (desiredStatus !== 'active' && desiredStatus !== 'inactive') throw statusError('GVM_INVALID_CARD_STATUS');
  return withGvmPage(cardNumber, page => setStatusOnPage(page, cardNumber, desiredStatus, beforeSave));
}

module.exports = { readGvmCardStatus, setGvmCardStatus, readStatusOnPage, setStatusOnPage, withGvmPage, openCardList, openCard, statusError };
