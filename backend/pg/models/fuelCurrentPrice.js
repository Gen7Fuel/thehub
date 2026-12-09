const { getPg } = require("../../config/pg");

const TABLE = "fuel_current_price";

/**
 * Upserts the current price configuration for a specific station/grade pairing.
 * Updates the price and the updated_at time track on collision.
 * @param {Object} priceData - { site, grade, price, last_updated_by }
 */
const upsertCurrentPrice = async ({ site, grade, fuel_grade_id, price, old_price, last_updated_by }, db = getPg()) => {
  const values = { price, old_price: old_price ?? null, last_updated_by: last_updated_by ?? null, updated_at: db.fn.now() };
  const [row] = await db(TABLE)
    .insert({ site, grade, fuel_grade_id, ...values })
    .onConflict(['site', 'fuel_grade_id'])
    .merge(values)
    .returning('*');
  return row;
};

/**
 * Fetches active prices configuration map across the network
 */
const getCurrentPrices = async () => {
  return getPg()(TABLE).select("*");
};

/**
 * Acquires all variant fuel prices specific to a location
 * @param {string} siteMongoId 
 */
const getCurrentPricesBySite = async (siteMongoId, db = getPg()) => {
  return db(TABLE).where({ site: siteMongoId });
};

module.exports = { TABLE, upsertCurrentPrice, getCurrentPrices, getCurrentPricesBySite };
