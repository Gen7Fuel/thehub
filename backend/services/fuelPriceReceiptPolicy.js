const SITES_WITHOUT_INFONET = ['687aa45d0d4d01e74f0b0e9e'];

const verificationLocations = (email) => ({ $or: [{ email }, { managerEmails: email }] });
const requiresInfonet = (site) => !SITES_WITHOUT_INFONET.includes(String(site));
const hasRequiredReceipts = (site, bulloch, infonet) =>
  Boolean(bulloch && (!requiresInfonet(site) || infonet));

function pendingFuelPriceLogs(db, sites) {
  return db('fuel_price_logs')
    .whereIn('site', sites)
    .andWhere(builder => {
      builder.whereNull('image_url').orWhere(infoNet => {
        infoNet.whereNotIn('site', SITES_WITHOUT_INFONET).whereNull('infonet_image_url');
      });
    })
    .where('created_at', '>=', db.raw("NOW() - INTERVAL '6 hours'"));
}

module.exports = { requiresInfonet, hasRequiredReceipts, verificationLocations, pendingFuelPriceLogs };
