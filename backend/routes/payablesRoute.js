const express = require('express');
const { createHash } = require('node:crypto');
const router = express.Router();
const mongoose = require('mongoose');
const { DateTime } = require('luxon');
const Payable = require('../models/Payables');
const Location = require('../models/Location');
// Rollback-only dependency for the paused Mongo Safe Sheet writers.
// const Safesheet = require('../models/Safesheet');
const PayableVendorTag = require('../models/PayableVendorTag');
const { logChange } = require('../middleware/changeLogger');
const { getPermissionMap } = require('../utils/permissionStore');
const { pushNotification } = require('../services/notificationService');
const { getPg } = require('../config/pg');
const { requirePermission } = require('../utils/requirePermission');
const { lockPayable, insertSafePayable, postSafePayable, reversePayablePostings, syncPayablePosting } = require('../services/safesheetLedger');
const { cashMethods, fundingAccounts, hasPayableSiteAccess, payableProofs, syncPayableCashAccount } = require('../services/payableCashAccounts');
const requirePayables = requirePermission('payables');

const requestSource = (req) => req.headers['x-action-source'] || 'payables';

// Helper: check if a user has effective access to a permId
function hasEffectiveAccess(user, role, permId) {
  const userOverride = user.customPermissionsArray?.find(p => p.permId === permId);
  if (userOverride !== undefined) return userOverride.value;
  if (role && role.permissionsArray) {
    const roleSetting = role.permissionsArray.find(p => p.permId === permId);
    return roleSetting ? roleSetting.value : false;
  }
  return false;
}

// GET all payables
router.get('/', async (req, res) => {
  try {
    const { location, from, to } = req.query;

    const filter = {};
    if (location) filter.location = location;

    if (from && to) {
      filter.date = {
        $gte: String(from).slice(0, 10),
        $lte: String(to).slice(0, 10),
      }
    }

    
    const payables = await Payable.find(filter)
      .populate('location', 'stationName csoCode')
      .sort({ createdAt: -1 });
    
    res.json(payables);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET all vendor tags (payable vendor name -> Sage Intacct vendor).
// Registered before '/:id' so "vendor-tags" isn't read as an id.
router.get('/vendor-tags', async (req, res) => {
  try {
    const tags = await PayableVendorTag.find({})
      .select('nameKey vendorName sageVendorId sageVendorName')
      .lean();
    res.json(tags);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET vendor autocomplete options for a site: global Sage tags plus every
// historical vendor used by payables at that site.
router.get('/vendor-options', async (req, res) => {
  try {
    const requestedLocation = String(req.query.location || '').trim();
    if (!requestedLocation) return res.status(400).json({ error: 'location is required' });
    const location = mongoose.isValidObjectId(requestedLocation)
      ? await Location.findById(requestedLocation).select('_id').lean()
      : await Location.findOne({ $or: [{ stationName: new RegExp(`^${requestedLocation.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }, { site: requestedLocation }] }).select('_id').lean();
    if (!location) return res.status(404).json({ error: 'Location not found' });

    const [tags, historicalNames] = await Promise.all([
      PayableVendorTag.find({}).select('nameKey vendorName sageVendorId sageVendorName').lean(),
      Payable.distinct('vendorName', { location: location._id, cashAccountId: { $exists: false }, vendorName: { $type: 'string', $ne: '' } }),
    ]);
    const options = new Map();
    tags.forEach((tag) => options.set(tag.nameKey, tag));
    historicalNames.forEach((name) => {
      const displayName = String(name).trim().replace(/\s+/g, ' ');
      const nameKey = displayName.toLowerCase();
      if (!options.has(nameKey)) options.set(nameKey, { nameKey, vendorName: displayName, sageVendorId: '', sageVendorName: '' });
    });
    res.json([...options.values()].sort((a, b) => a.vendorName.localeCompare(b.vendorName)));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT a vendor tag: set or change the Intacct vendor for a payable vendor name.
router.put('/vendor-tags', async (req, res) => {
  try {
    const { vendorName, sageVendorId, sageVendorName } = req.body || {};
    const name = typeof vendorName === 'string' ? vendorName.trim() : '';
    const id = typeof sageVendorId === 'string' ? sageVendorId.trim() : '';
    const sageName = typeof sageVendorName === 'string' ? sageVendorName.trim() : '';
    if (!name || !id || !sageName) {
      return res.status(400).json({ error: 'vendorName, sageVendorId and sageVendorName are required' });
    }
    const nameKey = PayableVendorTag.normalizeName(name);
    const before = await PayableVendorTag.findOne({ nameKey }).lean();
    const tag = await PayableVendorTag.findOneAndUpdate(
      { nameKey },
      {
        $set: { sageVendorId: id, sageVendorName: sageName, taggedBy: req.user?.email || '' },
        $setOnInsert: { vendorName: name },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();
    await logChange(req, {
      action: before ? 'update' : 'create', resourceType: 'payable-vendor-tag',
      resourceId: tag._id, resourceStore: 'mongodb', success: true, statusCode: 200,
      source: requestSource(req),
      message: `Payable vendor ${tag.vendorName} tagged as Sage vendor ${tag.sageVendorName}`,
      before, after: tag,
    });
    res.json({ nameKey: tag.nameKey, vendorName: tag.vendorName, sageVendorId: tag.sageVendorId, sageVendorName: tag.sageVendorName });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT the Intacct bill key created for a payable. Only the first call wins, so
// a payable can't be linked to two Intacct entries.
router.put('/:id/sage-bill', async (req, res) => {
  try {
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    if (!key) return res.status(400).json({ error: 'key is required' });
    const before = await Payable.findById(req.params.id).lean();
    const payable = await Payable.findOneAndUpdate(
      { _id: req.params.id, 'sageBill.key': { $exists: false } },
      { $set: { sageBill: { key, createdAt: new Date() } } },
      { new: true }
    ).lean();
    if (!payable) {
      const exists = await Payable.exists({ _id: req.params.id });
      return res.status(exists ? 409 : 404).json({ error: exists ? 'An Intacct entry is already linked to this payable' : 'Payable not found' });
    }
    await logChange(req, {
      action: 'update', resourceType: 'payable', resourceId: payable._id,
      resourceStore: 'mongodb', success: true, statusCode: 200,
      source: requestSource(req),
      message: `Sage bill ${key} linked to payable for ${payable.vendorName}`,
      before, after: payable,
    });
    res.json({ sageBill: payable.sageBill });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET single payable by ID
router.get('/cash-accounts', requirePayables, async (req, res) => {
  try {
    if (typeof req.query.site !== 'string' || !req.query.site) return res.status(400).json({ error: 'Choose a site.' });
    const location = await Location.findOne({ stationName: req.query.site }).select('stationName site').lean();
    if (!location) return res.status(404).json({ error: 'Site not found.' });
    if (!hasPayableSiteAccess(req.user, location)) return res.status(403).json({ error: 'You do not have access to this site.' });
    res.json(await fundingAccounts(getPg(), location._id).select('account.id', 'account.name').orderBy('account.name'));
  } catch (error) {
    console.error('Could not load payable funding accounts:', error);
    res.status(500).json({ error: 'Could not load Cash Accounts.' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const payable = await Payable.findById(req.params.id)
      .populate('location', 'stationName csoCode timezone');
    
    if (!payable) {
      return res.status(404).json({ error: 'Payable not found' });
    }
    
    res.json(payable);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST create new payable
router.post('/', (req, res, next) => req.body?.cashAccountId === undefined ? next() : requirePayables(req, res, next), async (req, res) => {
  try {
    const { vendorName, location, notes, paymentMethod, amount, images, date, cashAccountId, requestId } = req.body;
    if (requestId !== undefined && (typeof requestId !== 'string' ||
        !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(requestId))) {
      return res.status(400).json({ error: 'Invalid payable request ID.' });
    }
    if (cashAccountId === undefined && String(paymentMethod).toLowerCase() === 'bank') {
      return res.status(400).json({ error: 'Bank is only available for Cash Account funding.' });
    }
    let fundingSite;
    if (cashAccountId !== undefined) {
      if (typeof cashAccountId !== 'string' || !/^[1-9]\d{0,18}$/.test(cashAccountId) ||
          BigInt(cashAccountId) > 9223372036854775807n || !cashMethods.includes(paymentMethod) ||
          !mongoose.isObjectIdOrHexString(location)) {
        return res.status(400).json({ error: 'Select a valid Cash Account, site, and Safe, Till, or Bank.' });
      }
      fundingSite = await Location.findById(location).select('stationName site timezone').lean();
      if (!fundingSite) return res.status(404).json({ error: 'Site not found.' });
      if (!hasPayableSiteAccess(req.user, fundingSite)) return res.status(403).json({ error: 'You do not have access to this site.' });
      if (images !== undefined) payableProofs(images);
    }
    
    // Validation
    if (!vendorName || !location || !paymentMethod || amount === undefined) {
      return res.status(400).json({ 
        error: 'Missing required fields: vendorName, location, paymentMethod, amount' 
      });
    }
    
    if (amount < 0) {
      return res.status(400).json({ error: 'Amount must be non-negative' });
    }
    
    const dateStr = date
      ? String(date).slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    // Reuse MongoDB's unique primary key for offline retries. Scope each
    // request ID to the authenticated actor so it cannot identify another user's payable.
    const payableId = requestId && createHash('sha256')
      .update(`payable:${req.user._id}:${requestId.toLowerCase()}`).digest('hex').slice(0, 24);
    const payable = new Payable({
      ...(payableId && { _id: payableId }),
      vendorName,
      cashAccountId,
      location,
      notes,
      paymentMethod,
      amount,
      images: images || [],
      date: dateStr,
    });

    let replayed = false;
    const savedPayable = fundingSite
      ? await getPg().transaction(async trx => {
        if (payableId) {
          await lockPayable(trx, payableId);
          const existing = await Payable.findById(payableId);
          if (existing) {
            replayed = true;
            return existing;
          }
        }
        const account = await fundingAccounts(trx, fundingSite._id).where('account.id', cashAccountId)
          .forUpdate().first('account.id', 'account.name');
        if (!account) throw Object.assign(new Error('Select an active Cash Account with one Cash In column for this site.'), { status: 400 });
        payable.vendorName = `Cash Account: ${account.name}`;
        await syncPayableCashAccount(trx, payable, req.user._id, { location: fundingSite, account });
        if (paymentMethod === 'safe') await insertSafePayable(trx, payable, fundingSite, req.user._id);
        return payable.save();
      })
      : await payable.save().catch(async error => {
        if (!payableId || error.code !== 11000) throw error;
        const existing = await Payable.findById(payableId);
        if (!existing) throw error;
        replayed = true;
        return existing;
      });

    const populatedPayable = await Payable.findById(savedPayable._id)
      .populate('location', 'stationName csoCode timezone');
    if (replayed) {
      if (savedPayable.cashAccountId) {
        await syncPayablePosting(savedPayable._id, req.user._id, {
          paymentMethodProvided: true, syncCashAccount: syncPayableCashAccount,
        });
      } else if (savedPayable.paymentMethod === 'safe') {
        await postSafePayable(populatedPayable, req.user._id);
      }
      return res.status(200).json(populatedPayable);
    }
    
    // Mongo payout creation is paused after the PostgreSQL Safe Sheet cutover. Keep this block for rollback.
    // if (paymentMethod == 'safe') {
    //   try {
    //     const siteName = populatedPayable?.location?.stationName
    //     if (siteName) {
    //       const entryDate = populatedPayable.date
    //
    //       let sheet = await Safesheet.findOne({ site: siteName })
    //       if (!sheet) {
    //         sheet = await Safesheet.create({ site: siteName, initialBalance: 0, entries: [] })
    //       }
    //
    //       sheet.entries.push({
    //         date: entryDate,
    //         description: `Payout - ${vendorName}`,
    //         cashExpenseOut: Number(populatedPayable.amount || 0),
    //         payableId: savedPayable._id,
    //       })
    //       console.log('Entering into safesheet');
    //       await sheet.save()
    //     } else {
    //       console.warn('Safesheet entry skipped: missing stationName on payable.location')
    //     }
    //   } catch (e) {
    //     console.warn('Safesheet payable entry failed:', e?.message || e)
    //   }
    // }

    if (!fundingSite && savedPayable.paymentMethod === 'safe') {
      try {
        await postSafePayable(populatedPayable, req.user?._id);
      } catch (error) {
        // The payable already exists in Mongo. Returning a failure here would
        // cause the offline queue to retry creation and could duplicate it.
        console.warn(`PostgreSQL Safe Sheet posting failed for payable ${savedPayable._id}:`, error.message);
      }
    }
    
    // Audit log (success)
    try {
      await logChange(req, {
        action: 'create',
        resourceType: 'payable',
        resourceId: populatedPayable._id,
        success: true,
        statusCode: 201,
        resourceStore: 'mongodb',
        source: requestSource(req),
        message: `Payable created for ${populatedPayable.vendorName} — $${Number(populatedPayable.amount || 0).toFixed(2)} on ${populatedPayable.date}`,
        before: null,
        after: populatedPayable,
      });
    } catch (e) {
      // do not block response
    }

    res.status(201).json(populatedPayable);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    if (error.name === 'ValidationError') {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
});

// PUT update payable
router.put('/:id', async (req, res) => {
  try {
    const { vendorName, location, notes, paymentMethod, amount, images, date: dateField, requestInvoice } = req.body;

    // Validation
    if (amount !== undefined && amount < 0) {
      return res.status(400).json({ error: 'Amount must be non-negative' });
    }

    // Extra permission check: changing the business date requires payables.changeDate
    if (dateField !== undefined) {
      const permissionMap = getPermissionMap();
      const permId = permissionMap.get('payables.changeDate');
      if (!permId || !hasEffectiveAccess(req.user, req.user.role, permId)) {
        return res.status(403).json({ message: 'Access denied for payables.changeDate' });
      }
    }

    const updateData = {};
    if (vendorName !== undefined) updateData.vendorName = vendorName;
    if (notes !== undefined) updateData.notes = notes;
    if (paymentMethod !== undefined) updateData.paymentMethod = paymentMethod;
    if (amount !== undefined) updateData.amount = amount;
    if (images !== undefined) updateData.images = images;
    if (requestInvoice !== undefined) updateData.requestInvoice = requestInvoice;
    if (dateField !== undefined) {
      const day = String(dateField).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !DateTime.fromISO(day).isValid) {
        return res.status(400).json({ error: 'Invalid payable date' });
      }
      updateData.date = day;
    }

    const before = await Payable.findById(req.params.id).lean();
    if (!before) return res.status(404).json({ error: 'Payable not found' });
    if (!before.cashAccountId && String(paymentMethod).toLowerCase() === 'bank') {
      return res.status(400).json({ error: 'Bank is only available for Cash Account funding.' });
    }

    if (before.cashAccountId) {
      const linkedSite = await Location.findById(before.location).select('stationName site').lean();
      if (!linkedSite || !hasPayableSiteAccess(req.user, linkedSite)) return res.status(403).json({ error: 'You do not have access to this site.' });
      if (vendorName !== undefined && vendorName !== before.vendorName) {
        return res.status(400).json({ error: 'The vendor name on a Cash Account transaction cannot be changed. Delete the payable and create a new one.' });
      }
      if ((paymentMethod !== undefined && !cashMethods.includes(paymentMethod)) ||
          (amount !== undefined && (!Number.isSafeInteger(Math.round(amount * 100)) || Math.round(amount * 100) <= 0))) {
        return res.status(400).json({ error: 'Cash Account funding requires Safe, Till, or Bank and a positive amount.' });
      }
      if (images !== undefined) {
        payableProofs(images);
        if (!images.length && before.images?.length) {
          const requiredProof = await getPg()('cash_account_entries as entry')
            .join('cash_account_columns as column', 'column.id', 'entry.account_column_id')
            .where({ 'entry.payable_id': String(before._id), 'column.proof_required': true }).first('entry.id');
          if (requiredProof) return res.status(400).json({ error: 'Attach proof for this Cash Account.' });
        }
      }
      delete updateData.vendorName;
    }

    if (location !== undefined) {
      const requestedLocationId = location?._id ?? location;
      if (!mongoose.isObjectIdOrHexString(requestedLocationId) ||
          String(requestedLocationId).toLowerCase() !== String(before.location)) {
        return res.status(400).json({ error: 'The site cannot be changed on an existing payable.' });
      }
    }

    const updateOptions = { new: true, runValidators: true };

    const payable = await Payable.findByIdAndUpdate(
      req.params.id,
      updateData,
      updateOptions
    ).populate('location', 'stationName csoCode email');

    if (!payable) {
      return res.status(404).json({ error: 'Payable not found' });
    }
    // Audit log (success)
    try {
      await logChange(req, {
        action: 'update',
        resourceType: 'payable',
        resourceId: payable._id,
        success: true,
        statusCode: 200,
        resourceStore: 'mongodb',
        source: requestSource(req),
        message: `Payable updated for ${payable.vendorName} — $${Number(payable.amount || 0).toFixed(2)} on ${payable.date}`,
        before,
        after: payable,
      });
    } catch (e) {}

    if (dateField !== undefined || paymentMethod !== undefined || amount !== undefined || (before.cashAccountId && images !== undefined)) {
      try {
        await syncPayablePosting(payable._id, req.user?._id, {
          paymentMethodProvided: paymentMethod !== undefined || Boolean(before.cashAccountId),
          syncCashAccount: syncPayableCashAccount,
        });
      } catch (error) {
        console.warn(`Safe Sheet sync failed for payable ${payable._id}:`, error.message);
        return res.status(503).json({
          error: before.cashAccountId
            ? 'Payable was saved, but ledger sync failed. Retry the update.'
            : 'Payable was saved, but Safe Sheet sync failed. Retry the update.',
        });
      }
    }

    if (requestInvoice === true) {
      const loc = payable.location
      const locationEmail = loc?.email
      if (locationEmail) {
        const redirectUrl = `https://app.gen7fuel.com/payables/list`
        pushNotification({
          io: null,
          recipientEmails: [locationEmail],
          bccEmails: ['mohammad@gen7fuel.com'],
          slug: 'payable-invoice-requested',
          subject: `📄 Invoice Required – ${loc.stationName} – ${payable.vendorName}`,
          fieldValues: {
            site: loc.stationName,
            vendorName: payable.vendorName,
            paymentMethod: payable.paymentMethod,
            amount: (payable.amount || 0).toFixed(2),
            date: payable.date || new Date(payable.createdAt).toLocaleDateString('en-CA', { timeZone: 'UTC' }),
            redirectUrl,
          },
          type: 'system',
        }).catch(e => console.error('Payable invoice notification error:', e))
      }
    }

    res.json(payable);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    if (error.name === 'ValidationError') {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
});

// DELETE payable
router.delete('/:id', async (req, res) => {
  try {
    const payable = await Payable.findById(req.params.id);

    if (!payable) {
      return res.status(404).json({ error: 'Payable not found' });
    }

    if (payable.cashAccountId) {
      const linkedSite = await Location.findById(payable.location).select('stationName site').lean();
      if (!linkedSite || !hasPayableSiteAccess(req.user, linkedSite)) return res.status(403).json({ error: 'You do not have access to this site.' });
    }

    await getPg().transaction(async trx => {
      // Look up the source ID even if the payable's current method has changed.
      await reversePayablePostings(trx, payable._id, req.user?._id);
      if (payable.cashAccountId) await syncPayableCashAccount(trx, payable, req.user._id, { deleting: true });
      // Mongo payout removal is paused after the PostgreSQL Safe Sheet cutover. Keep this block for rollback.
      // try {
      //   await Safesheet.findOneAndUpdate(
      //     { 'entries.payableId': payable._id },
      //     { $pull: { entries: { payableId: payable._id } } }
      //   );
      // } catch {
      //   throw new Error('Failed to remove linked safesheet entry; payable was not deleted.');
      // }

      await Payable.findByIdAndDelete(payable._id);
    });

    // Audit log (success)
    try {
      await logChange(req, {
        action: 'delete',
        resourceType: 'payable',
        resourceId: payable._id,
        success: true,
        statusCode: 200,
        resourceStore: 'mongodb',
        source: requestSource(req),
        message: `Payable deleted for ${payable.vendorName} — $${Number(payable.amount || 0).toFixed(2)} on ${payable.date}`,
        before: payable,
        after: null,
      });
    } catch (e) {}

    res.json({ message: 'Payable deleted successfully', deletedPayable: payable });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET summary statistics
router.get('/stats/summary', async (req, res) => {
  try {
    const { location, date } = req.query;
    
    const matchFilter = {};
    if (location) matchFilter.location = new mongoose.Types.ObjectId(location);
    
    if (date) {
      matchFilter.date = String(date).slice(0, 10);
    }
    
    const stats = await Payable.aggregate([
      { $match: matchFilter },
      {
        $group: {
          _id: null,
          totalAmount: { $sum: '$amount' },
          totalCount: { $sum: 1 },
          avgAmount: { $avg: '$amount' },
          paymentMethods: { $addToSet: '$paymentMethod' }
        }
      }
    ]);
    
    const result = stats[0] || {
      totalAmount: 0,
      totalCount: 0,
      avgAmount: 0,
      paymentMethods: []
    };
    
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
