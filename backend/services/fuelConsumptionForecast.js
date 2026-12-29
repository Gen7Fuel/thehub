const moment = require("moment-timezone");
const Location = require("../models/Location");
const FuelOrder = require("../models/fuel/FuelOrder");
const FuelSales = require("../models/fuel/FuelSales");
const FuelStationTank = require("../models/fuel/FuelStationTank");
const { createFuelSalesEstimator } = require("../utils/fuelSalesEstimates");

const DATE_FORMAT = "YYYY-MM-DD";
const TIMEZONE = "America/Toronto";

async function getFuelConsumptionForecast(stationIds, today) {
  const startDate = today.format(DATE_FORMAT);
  const endDate = today.clone().add(6, "days").format(DATE_FORMAT);
  const days = Array.from({ length: 7 }, (_, offset) => ({
    date: today.clone().add(offset, "days").format(DATE_FORMAT),
    sales: new Map(),
    orders: new Map(),
  }));

  const locations = await Location.find(
    stationIds.length ? { _id: { $in: stationIds } } : { type: "store" },
    "timezone site stationName csoCode",
  ).lean();
  if (!locations.length) return [];

  const locationIds = locations.map(({ _id }) => _id);
  const stationTimezones = new Map(locations.map(({ _id, timezone }) => [String(_id), timezone || TIMEZONE]));
  const orderDateFilters = locations.map(({ _id }) => {
    const timezone = stationTimezones.get(String(_id));
    return {
      station: _id,
      estimatedDeliveryDate: {
        $gte: moment.tz(startDate, DATE_FORMAT, timezone).toDate(),
        $lt: moment.tz(endDate, DATE_FORMAT, timezone).add(1, "day").toDate(),
      },
    };
  });

  const [tanks, savedSales, upcomingOrders] = await Promise.all([
    FuelStationTank.find({ stationId: { $in: locationIds } }, "stationId grade").lean(),
    FuelSales.find({
      stationId: { $in: locationIds },
      date: { $gte: new Date(`${startDate}T00:00:00.000Z`), $lte: new Date(`${endDate}T00:00:00.000Z`) },
      "salesData.estVolume": { $type: "number" },
    }, "stationId date salesData.grade salesData.estVolume").lean(),
    FuelOrder.find({
      currentStatus: { $in: ["Created", "In Transit"] },
      $or: orderDateFilters,
    }, "station estimatedDeliveryDate items.grade items.ltrs").lean(),
  ]);

  const tanksByStation = new Map();
  for (const tank of tanks) {
    const key = String(tank.stationId);
    if (!tanksByStation.has(key)) tanksByStation.set(key, []);
    tanksByStation.get(key).push(tank);
  }

  const estimatesByStationDate = new Map();
  for (const record of savedSales) {
    const key = `${record.stationId}:${record.date.toISOString().slice(0, 10)}`;
    const estimates = estimatesByStationDate.get(key) ?? new Map();
    for (const { grade, estVolume } of record.salesData) {
      if (Number.isFinite(estVolume) && estVolume > 0 && !estimates.has(grade)) estimates.set(grade, estVolume);
    }
    estimatesByStationDate.set(key, estimates);
  }

  await Promise.all(locations.map(async station => {
    const stationTanks = tanksByStation.get(String(station._id)) ?? [];
    const grades = [...new Set(stationTanks.map(tank => tank.grade))];
    const timezone = stationTimezones.get(String(station._id));
    let estimateSales;
    for (const day of days) {
      const saved = estimatesByStationDate.get(`${station._id}:${day.date}`) ?? new Map();
      let fallback = {};
      if (grades.some(grade => !saved.has(grade))) {
        estimateSales ??= await createFuelSalesEstimator(station, stationTanks);
        fallback = await estimateSales(moment.tz(day.date, DATE_FORMAT, timezone));
      }
      for (const grade of grades) {
        const volume = saved.get(grade) ?? fallback[grade] ?? 0;
        day.sales.set(grade, (day.sales.get(grade) ?? 0) + volume);
      }
    }
  }));

  const daysByDate = new Map(days.map(day => [day.date, day]));
  for (const order of upcomingOrders) {
    const timezone = stationTimezones.get(String(order.station));
    const date = moment.tz(order.estimatedDeliveryDate, timezone).format(DATE_FORMAT);
    const { orders } = daysByDate.get(date);
    for (const { grade, ltrs } of order.items) {
      orders.set(grade, (orders.get(grade) ?? 0) + (Number(ltrs) || 0));
    }
  }

  return days.map(({ date, sales, orders }) => ({
    date,
    estimatedSales: Array.from(sales, ([grade, volume]) => ({ grade, volume })),
    upcomingOrders: Array.from(orders, ([grade, volume]) => ({ grade, volume })),
  }));
}

module.exports = { getFuelConsumptionForecast, TIMEZONE };
