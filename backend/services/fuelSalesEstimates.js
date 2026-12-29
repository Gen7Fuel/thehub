const moment = require('moment-timezone');
const { cronLog } = require('../runtime/cronRunContext');
const Location = require('../models/Location');
const FuelStationTank = require('../models/fuel/FuelStationTank');
const FuelSales = require('../models/fuel/FuelSales');
const FuelSalesArchived = require('../models/fuel/FuelSalesArchived');
const { createFuelSalesEstimator } = require('../utils/fuelSalesEstimates');
const { estimatedFuelSalesUpdate } = require('../utils/fuelSalesUpdates');

const TIMEZONE = 'America/Toronto';
const DATE_FORMAT = 'YYYY-MM-DD';

async function runFuelSalesEstimates({ fromDate, toDate } = {}) {
  const today = moment.tz(TIMEZONE).startOf('day');
  const from = fromDate === undefined ? today.clone() : moment.tz(fromDate, DATE_FORMAT, true, TIMEZONE);
  const to = toDate === undefined ? from.clone().add(6, 'days') : moment.tz(toDate, DATE_FORMAT, true, TIMEZONE);
  if (!from.isValid() || !to.isValid() || to.isBefore(from, 'day')) {
    throw new RangeError('Use YYYY-MM-DD dates with fromDate on or before toDate.');
  }

  const stations = await Location.find({ type: 'store' }).select('timezone site stationName csoCode').lean();
  const summary = { fromDate: from.format(DATE_FORMAT), toDate: to.format(DATE_FORMAT),
    stations: 0, processed: 0, changed: 0, failed: 0 };

  for (const station of stations) {
    try {
      const tanks = await FuelStationTank.find({ stationId: station._id }).select('grade').lean();
      if (!tanks.length) continue;

      summary.stations++;
      const estimateSales = await createFuelSalesEstimator(station, tanks);
      const timezone = station.timezone || TIMEZONE;
      const stationToday = moment.tz(timezone).format(DATE_FORMAT);
      for (const day = from.clone(); day.isSameOrBefore(to, 'day'); day.add(1, 'day')) {
        const date = day.format(DATE_FORMAT);
        const estimates = await estimateSales(moment.tz(date, DATE_FORMAT, timezone));
        if (!Object.keys(estimates).length) continue;
        const roundedEstimates = Object.fromEntries(Object.entries(estimates).map(([grade, volume]) => {
          const hundredths = volume * 100;
          // Ignore floating-point noise when the estimate already has two decimal places.
          return [grade, Math.ceil(hundredths - Number.EPSILON * hundredths) / 100];
        }));

        const query = { stationId: station._id, date: new Date(date + 'T00:00:00.000Z') };
        const archived = day.isBefore(today, 'day') && await FuelSalesArchived.exists(query);
        const model = archived ? FuelSalesArchived : FuelSales;
        const update = estimatedFuelSalesUpdate(roundedEstimates, { clearLegacyLiveFlag: date > stationToday });
        const result = await model.updateOne(query, update, {
          upsert: !archived,
          setDefaultsOnInsert: false,
        });
        summary.processed++;
        summary.changed += result.modifiedCount + result.upsertedCount;
      }
    } catch (error) {
      summary.failed++;
      cronLog.error('Could not finish estimating station fuel sales', {
        stationId: String(station._id), errorType: error.name,
      });
    }
  }
  cronLog.info('Fuel sales estimate totals', summary);
  if (summary.failed && summary.processed) cronLog.partial('some_fuel_estimates_failed');
  else if (summary.failed) cronLog.fail('fuel_estimates_failed');
  else if (!summary.processed) cronLog.skip('no_fuel_estimates_available');
  return summary;
}

module.exports = { runFuelSalesEstimates, TIMEZONE };
