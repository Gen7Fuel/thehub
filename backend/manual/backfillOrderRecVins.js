/**
 * Backfills the vendor item number (`vin`) on items of store-created (scan-to-order) order recs
 * that already have a vendor but whose items were saved without a VIN.
 *
 * Only ever $sets `categories.<i>.items.<j>.vin` on items whose VIN is currently blank, so it never
 * overwrites a VIN and is safe to re-run. Dry run by default.
 *
 *   node manual/backfillOrderRecVins.js                     # dry run, all scanner orders
 *   node manual/backfillOrderRecVins.js --id 1632           # dry run, one order (integerId)
 *   node manual/backfillOrderRecVins.js --id 1632 --commit  # write
 */
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const OrderRec = require('../models/OrderRec');
const Vendor = require('../models/Vendor');
const Location = require('../models/Location');
const { getOrderRecExportVins } = require('../services/sqlService');
const { resolveVinUpdates } = require('../services/orderRecVins');

const args = process.argv.slice(2);
const COMMIT = args.includes('--commit');
const idIndex = args.indexOf('--id');
const integerId = idIndex >= 0 ? Number(args[idIndex + 1]) : null;

(async () => {
  await connectDB();
  console.log(COMMIT ? 'COMMIT mode' : 'DRY RUN (add --commit to write)');
  const filter = { source: 'scanner', vendor: { $nin: ['', null] } };
  if (integerId !== null) {
    if (!Number.isInteger(integerId)) throw new Error('--id must be a whole number');
    filter.integerId = integerId;
  }
  const orders = await OrderRec.find(filter).lean();
  let touched = 0;
  let itemsFilled = 0;
  for (const order of orders) {
    const vendorDoc = mongoose.isValidObjectId(order.vendor)
      ? await Vendor.findOne({ _id: order.vendor, location: order.site }).lean()
      : null;
    if (!vendorDoc) { console.log(`#${order.integerId}: vendor not found for ${order.site}, skipped`); continue; }
    const updates = await resolveVinUpdates({ order, vendorDoc, Location, getOrderRecExportVins });
    const count = Object.keys(updates).length;
    if (!count) continue;
    console.log(`#${order.integerId} (${order.site}, ${vendorDoc.name}): ${count} VIN(s) to fill`);
    if (COMMIT) {
      // Re-check each item is still blank in the write itself.
      const blankGuards = Object.keys(updates).map(path => ({ [path]: { $in: ['', null] } }));
      const result = await OrderRec.updateOne({ _id: order._id, vendor: order.vendor, $and: blankGuards }, { $set: updates }, { timestamps: false });
      if (!result.modifiedCount) { console.log(`  changed while running, skipped`); continue; }
    }
    touched += 1;
    itemsFilled += count;
  }
  console.log(`${COMMIT ? 'Updated' : 'Would update'} ${touched} order(s), ${itemsFilled} item(s); scanned ${orders.length}.`);
  await mongoose.disconnect();
  process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
