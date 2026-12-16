/**
 * Rules for syncing GVM Unifi cards into the Hub `fleets` collection. Pure: no browser, database or network.
 *
 * - Cards match on the 16-digit card number.
 * - GVM "Not Active" turns an active Hub card inactive. GVM "Active" turns an inactive one active.
 *   A cancelled, lost or stolen Hub card is never changed; if GVM shows it Active it is listed for review.
 * - An existing card keeps its customer name, except the placeholder "Unassigned", which the GVM account replaces.
 *   Any other difference is listed for review.
 * - GVM "Full Name" fills the driver name only when Hub has none. Make/model, plate, notes and site are never touched.
 * - New GVM cards are created with the account as customer, the full name as driver and no site.
 * - Hub cards absent from the verified GVM list are removed.
 */

const CARD_NUMBER = /^\d{16}$/;
const BLOCKED = ['cancelled', 'lost', 'stolen'];
// refuse to write when the result looks like a broken read of GVM rather than a real change
const MIN_SEEN_RATIO = 0.5;
const MASS_DEACTIVATION_FLOOR = 20;
const MASS_DEACTIVATION_RATIO = 0.2;

const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const comparable = (value) => clean(value).toLowerCase().replace(/[.,]/g, '');
const lastFour = (number) => `…${String(number).slice(-4)}`;
const PLACEHOLDER = 'unassigned';
// GVM shortens long names in its card list with a literal "..."
const CUT = /\s*(\.\.\.|…)$/;
const isCut = (name) => CUT.test(name);

const parcelServiceSuffixes = new Set(['0928', '0929', '0930', '0931', '0932', '0933']);

function confirmedParcelServiceSuffix(card) {
  const shown = clean(card.accountName);
  const number = clean(card.cardNumber);
  if (!CARD_NUMBER.test(number) || !isCut(shown) || shown.replace(CUT, '').toLowerCase() !== 'official parcel s') {
    return null;
  }
  const suffix = number.slice(-4);
  return parcelServiceSuffixes.has(suffix) ? suffix : null;
}

/** Resolves shortened GVM account names using the full names or a confirmed card-to-account match. */
function resolveAccountNames(cards, accountNames) {
  const names = [...new Set(accountNames.map(clean).filter((name) => name && !isCut(name)))];
  const parcelServiceCounts = new Map();
  for (const card of cards) {
    const suffix = confirmedParcelServiceSuffix(card);
    if (suffix) parcelServiceCounts.set(suffix, (parcelServiceCounts.get(suffix) ?? 0) + 1);
  }
  return cards.map((card) => {
    const shown = clean(card.accountName);
    if (!isCut(shown)) return card;
    const confirmedSuffix = confirmedParcelServiceSuffix(card);
    // The fleet owner confirmed the account for these six truncated entries.
    if (confirmedSuffix) {
      return parcelServiceCounts.get(confirmedSuffix) === 1 ? { ...card, accountName: 'Official Parcel Service - Sai' } : card;
    }
    const start = shown.replace(CUT, '').toLowerCase();
    const matches = names.filter((name) => name.toLowerCase().startsWith(start));
    return matches.length === 1 ? { ...card, accountName: matches[0] } : card;
  });
}

function normalizeStatus(value) {
  const status = clean(value).toLowerCase();
  if (status === 'active') return 'active';
  if (status === 'not active') return 'inactive';
  return null;
}

function getSnapshotNumbers({ cards, total }) {
  if (!Array.isArray(cards) || !Number.isSafeInteger(total) || total <= 0 || cards.length !== total) {
    throw new Error('SYNC_REFUSED: GVM did not return a complete non-empty card list. No fleet cards were changed.');
  }
  const numbers = new Set(cards.map((card) => clean(card?.cardNumber)));
  if (numbers.size !== total || [...numbers].some((number) => !CARD_NUMBER.test(number))) {
    throw new Error('SYNC_REFUSED: GVM returned duplicate or invalid card numbers. No fleet cards were changed.');
  }
  return numbers;
}

function planCardSync(gvmCards, hubCards) {
  const review = [];
  const creates = [];
  const updates = [];
  const removals = [];
  const counts = new Map();
  for (const card of gvmCards) counts.set(clean(card.cardNumber), (counts.get(clean(card.cardNumber)) || 0) + 1);
  const hubByNumber = new Map(hubCards.map((card) => [clean(card.fleetCardNumber), card]));
  const seen = new Set();

  for (const raw of gvmCards) {
    const number = clean(raw.cardNumber);
    if (seen.has(number)) continue;
    seen.add(number);
    const account = clean(raw.accountName);
    const fullName = clean(raw.fullName);
    const status = normalizeStatus(raw.status);
    const note = (kind, detail) => review.push({ kind, card: lastFour(number), account, detail });

    if (!CARD_NUMBER.test(number)) { note('bad-number', 'GVM card number is not 16 digits; skipped'); continue; }
    if (counts.get(number) > 1) { note('duplicate-in-gvm', 'GVM lists this card more than once; skipped'); continue; }
    if (!status) { note('unknown-status', `GVM status "${clean(raw.status)}" is not understood; skipped`); continue; }

    const hub = hubByNumber.get(number);
    if (!hub) {
      if (!account) { note('no-account', 'new card has no account name; not created'); continue; }
      if (isCut(account)) { note('account-name-cut', 'GVM shows only part of the account name; new card not created'); continue; }
      creates.push({ fleetCardNumber: number, customerName: account, driverName: fullName, status });
      continue;
    }

    const current = hub.status || 'active';
    if (BLOCKED.includes(current)) {
      if (status === 'active') note('blocked-but-active', `Hub says ${current}, GVM says Active; left ${current}`);
    } else if (current !== status) {
      updates.push({ fleetCardNumber: number, field: 'status', from: current, to: status });
    }
    if (!clean(hub.driverName) && fullName) {
      updates.push({ fleetCardNumber: number, field: 'driverName', from: hub.driverName ?? '', to: fullName });
    }
    // a cut-off GVM name can only show a difference in the part that is visible
    const differs = isCut(account)
      ? !comparable(hub.customerName).startsWith(comparable(account.replace(CUT, '')))
      : comparable(account) !== comparable(hub.customerName);
    // "Unassigned" is a placeholder, so a real GVM account replaces it; every other Hub name is kept
    if (account && !isCut(account) && comparable(hub.customerName) === PLACEHOLDER && comparable(account) !== PLACEHOLDER) {
      updates.push({ fleetCardNumber: number, field: 'customerName', from: hub.customerName, to: account });
    } else if (account && differs) {
      note('account-differs', `Hub customer "${clean(hub.customerName)}", GVM account "${account}"; Hub name kept`);
    }
  }

  for (const hub of hubCards) {
    if (!seen.has(clean(hub.fleetCardNumber))) {
      removals.push({ _id: hub._id, fleetCardNumber: hub.fleetCardNumber });
      review.push({ kind: 'not-in-gvm', card: lastFour(hub.fleetCardNumber), account: clean(hub.customerName),
        detail: `in Hub (${hub.status || 'active'}) but not listed by GVM` });
    }
  }

  const blockers = [];
  const matched = hubCards.filter((card) => seen.has(clean(card.fleetCardNumber))).length;
  if (gvmCards.length === 0) blockers.push('GVM returned no cards');
  if (hubCards.length && matched < hubCards.length * MIN_SEEN_RATIO) {
    blockers.push(`only ${matched} of ${hubCards.length} Hub cards were found in GVM`);
  }
  if (matched + creates.length !== gvmCards.length) {
    blockers.push('not all GVM cards can be matched or created from the card list');
  }
  if (removals.some((card) => !card._id)) {
    blockers.push('one or more Hub-only cards have no record ID');
  }
  const deactivations = updates.filter((u) => u.field === 'status' && u.to === 'inactive').length;
  const active = hubCards.filter((card) => (card.status || 'active') === 'active').length;
  if (deactivations > Math.max(MASS_DEACTIVATION_FLOOR, active * MASS_DEACTIVATION_RATIO)) {
    blockers.push(`${deactivations} of ${active} active cards would be deactivated at once`);
  }

  return { creates, updates, removals, review, blockers, totals: { gvm: gvmCards.length, hub: hubCards.length, matched } };
}

/** Database operations for a plan. Each update only applies if the card still holds the value the plan was made from. */
function toBulkOperations(plan) {
  const inserts = plan.creates.map((card) => ({
    updateOne: {
      filter: { fleetCardNumber: card.fleetCardNumber },
      update: { $setOnInsert: { ...card, vehicleMakeModel: '', numberPlate: '', notes: '', site: '' } },
      upsert: true,
    },
  }));
  const changes = plan.updates.map((change) => {
    let guard = change.from;
    if (change.field === 'driverName') guard = { $in: [change.from, '', null] };
    if (change.field === 'status' && change.from === 'active') guard = { $in: ['active', null] };
    return {
      updateOne: {
        filter: { fleetCardNumber: change.fleetCardNumber, [change.field]: guard },
        update: { $set: { [change.field]: change.to } },
      },
    };
  });
  return [...inserts, ...changes];
}

module.exports = { getSnapshotNumbers, planCardSync, toBulkOperations, normalizeStatus, resolveAccountNames };
