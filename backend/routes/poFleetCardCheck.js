const { createHmac } = require('node:crypto');
const express = require('express');
const { DateTime } = require('luxon');
const { Types } = require('mongoose');
const Fleet = require('../models/Fleet');
const Location = require('../models/Location');
const { PoFleetCardCheck, FAILED_STATUSES } = require('../models/PoFleetCardCheck');
const { fleetCardCheckResult } = require('../services/fleetCardCheck');
const { accessibleSiteNames } = require('../services/stationAuditTrackerAccess');
const { requirePermission } = require('../utils/requirePermission');

const CHECK_PERMISSION = 'po';
const LOG_PERMISSION = 'po.cardCheckLog';
const LOGGER_PREFIX = '[PO card check]';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const CHECK_FIELDS = 'customerName status';
const LOG_FIELDS = '_id site checkedAt cardLast4 status hubAccount fleetCustomerName notificationStatus';

const invalidFilters = () => new Error('Invalid card check log filters.');
const safeLabel = (value) => typeof value === 'string'
  ? value.trim().replace(/\s+/g, ' ').replace(/\d{16,}/g, digits => `•••• ${digits.slice(-4)}`)
  : '';

function allowedSites(user) {
  const grants = user.site_access;
  return accessibleSiteNames(user).filter(site =>
    (grants instanceof Map ? grants.get(site) : grants?.[site]) !== false);
}

function dateFilter(raw) {
  if (typeof raw !== 'string' || !DATE_TIME.test(raw)) throw invalidFilters();
  const date = DateTime.fromISO(raw);
  if (!date.isValid) throw invalidFilters();
  return date.toJSDate();
}

function cursorFor(event) {
  return Buffer.from(`${event.checkedAt.toISOString()}|${event._id}`).toString('base64url');
}

function logQuery(query, sites) {
  const { site, status, from, to, cursor, limit } = query;
  if (site !== undefined && (typeof site !== 'string' || !site.trim())) throw invalidFilters();
  if (status !== undefined && !FAILED_STATUSES.includes(status)) throw invalidFilters();
  if (limit !== undefined && (typeof limit !== 'string' || !/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > 100)) {
    throw invalidFilters();
  }

  const filter = { site: site === undefined ? { $in: sites } : site };
  if (status !== undefined) filter.status = status;
  if (from !== undefined || to !== undefined) {
    const first = from === undefined ? undefined : dateFilter(from);
    const last = to === undefined ? undefined : dateFilter(to);
    if (first && last && first >= last) throw invalidFilters();
    filter.checkedAt = { ...(first && { $gte: first }), ...(last && { $lt: last }) };
  }
  if (cursor !== undefined) {
    if (typeof cursor !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(cursor)) throw invalidFilters();
    const [time, id, extra] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
    if (!OBJECT_ID.test(id) || extra !== undefined) throw invalidFilters();
    const boundary = dateFilter(time);
    filter.$or = [
      { checkedAt: { $lt: boundary } },
      { checkedAt: boundary, _id: { $lt: new Types.ObjectId(id) } },
    ];
  }
  return { filter, limit: limit === undefined ? 50 : Number(limit) };
}

function eventView(event) {
  return {
    id: String(event._id),
    site: event.site,
    checkedAt: event.checkedAt,
    cardLast4: event.cardLast4,
    status: event.status,
    hubAccount: event.hubAccount ?? '',
    fleetCustomerName: event.fleetCustomerName ?? '',
    notificationStatus: event.notificationStatus,
  };
}

function createPoFleetCardCheckRouter({
  fleet = Fleet,
  locations = Location,
  events = PoFleetCardCheck,
  readPermissionMap,
  now = () => new Date(),
  eventKeySecret = () => process.env.JWT_SECRET,
  logger = console,
} = {}) {
  const router = express.Router();

  router.post('/fleet-card-check', requirePermission(CHECK_PERMISSION, { getPermissionMap: readPermissionMap }), async (req, res) => {
    const { cardNumber, stationName, checkId } = req.body || {};
    if (typeof cardNumber !== 'string' || !/^\d{16}$/.test(cardNumber) ||
        typeof stationName !== 'string' || !stationName.trim() || stationName.length > 200 ||
        typeof checkId !== 'string' || !UUID.test(checkId)) {
      return res.status(400).json({ message: 'Enter a valid fleet card number and site.' });
    }
    const site = stationName.trim();
    if (!allowedSites(req.user).includes(site)) {
      return res.status(403).json({ message: 'Access denied for this site.' });
    }

    let location;
    let card;
    try {
      [location, card] = await Promise.all([
        locations.findOne({ type: 'store', stationName: site }).select('timezone').lean(),
        fleet.findOne({ fleetCardNumber: cardNumber }).select(CHECK_FIELDS),
      ]);
    } catch {
      logger.error(`${LOGGER_PREFIX} Fleet card verification failed.`);
      return res.status(500).json({ message: 'Fleet card verification failed.' });
    }
    if (!location) return res.status(404).json({ message: 'Site not found.' });

    const result = fleetCardCheckResult(card, { includeCard: false });
    if (!result.valid) {
      const checkedAt = now();
      const status = FAILED_STATUSES.includes(result.reason) ? result.reason : 'unknown';
      if (status === 'unknown') {
        result.status = status;
        result.reason = status;
      }
      try {
        // Bind the retry key to this exact check without storing or indexing its full card number.
        const eventKey = createHmac('sha256', eventKeySecret())
          .update(JSON.stringify(['po-fleet-card-check', String(req.user._id), checkId.toLowerCase(), site, cardNumber]))
          .digest('hex');
        await events.updateOne({ eventKey }, { $setOnInsert: {
          eventKey,
          site,
          timezone: location.timezone,
          checkedAt,
          cardLast4: cardNumber.slice(-4),
          status,
          operatorId: req.user._id,
          hubAccount: safeLabel(req.user.email),
          fleetId: card?._id,
          fleetCustomerName: safeLabel(card?.customerName),
          notificationStatus: 'pending',
          notificationAvailableAt: checkedAt,
        } }, { upsert: true, runValidators: true });
      } catch (error) {
        if (error?.code !== 11000) logger.error(`${LOGGER_PREFIX} Exception event could not be recorded.`);
      }
    }
    return res.set('Cache-Control', 'private, no-store').json(result);
  });

  router.get('/fleet-card-check-log', requirePermission(LOG_PERMISSION, { getPermissionMap: readPermissionMap }), async (req, res) => {
    const sites = allowedSites(req.user).sort((a, b) => a.localeCompare(b));
    let page;
    try {
      page = logQuery(req.query, sites);
    } catch (error) {
      return res.status(400).json({ message: error.message });
    }
    if (req.query.site !== undefined && !sites.includes(req.query.site)) {
      return res.status(403).json({ message: 'Access denied for this site.' });
    }

    try {
      const { filter, limit } = page;
      const records = sites.length
        ? await events.find(filter).select(LOG_FIELDS).sort({ checkedAt: -1, _id: -1 }).limit(limit + 1).lean()
        : [];
      const visible = records.slice(0, limit);
      return res.set('Cache-Control', 'private, no-store').json({
        events: visible.map(eventView),
        sites,
        nextCursor: records.length > limit ? cursorFor(visible.at(-1)) : null,
      });
    } catch {
      logger.error(`${LOGGER_PREFIX} Exception log could not be read.`);
      return res.status(500).json({ message: 'Fleet card check log could not be loaded.' });
    }
  });
  return router;
}

module.exports = { createPoFleetCardCheckRouter };
