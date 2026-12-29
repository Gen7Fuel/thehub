const cron = require('../runtime/scheduler').forModule('fuelSalesEstimatesCron');
const { runFuelSalesEstimates, TIMEZONE } = require('../services/fuelSalesEstimates');

cron.schedule('0 7 * * *', () => runFuelSalesEstimates(), { timezone: TIMEZONE });

module.exports = { runFuelSalesEstimates };
