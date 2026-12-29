const FuelSales = require('../models/fuel/FuelSales');
const { createKardpollSalesResolver } = require('../services/kardpollFuelSales');

async function createFuelSalesEstimator(station, tanks) {
  const regularGrade = tanks.some(tank => tank.grade === 'E15') &&
    !tanks.some(tank => tank.grade === 'Regular') ? 'E15' : 'Regular';
  const getCardlockSales = await createKardpollSalesResolver(station, regularGrade);
  const getPosGrade = grade => grade === 'Regular' ? regularGrade : grade;

  return day => getAverageSales(station._id, day, getCardlockSales, getPosGrade);
}

async function getAverageSales(stationId, targetDate, getCardlockSales, getPosGrade) {
  const dayOfWeek = targetDate.clone().locale("en").format("dddd");
  const startOfTarget = new Date(`${targetDate.format("YYYY-MM-DD")}T00:00:00.000Z`);

  // Fetch up to 5 instances to increase the chance of finding 3 "good" data points
  const pastSales = await FuelSales.find({
    stationId,
    dayOfWeek,
    date: { $lt: startOfTarget },
  })
    .sort({ date: -1 })
    .limit(5)
    .lean();

  const posByDate = new Map();
  for (const record of pastSales) {
    const date = record.date.toISOString().slice(0, 10);
    if (!posByDate.has(date)) posByDate.set(date, record.salesData);
  }
  const recentWeekdays = Array.from({ length: 5 }, (_, index) =>
    targetDate.clone().subtract(index + 1, "weeks").format("YYYY-MM-DD"),
  );
  const dates = [...new Set([...posByDate.keys(), ...recentWeekdays])];
  const cardlockByDate = await getCardlockSales(dates);
  const sampleDates = dates.filter(date =>
    posByDate.has(date) || cardlockByDate.get(date)?.volumes.size,
  ).sort().reverse().slice(0, 5);

  // Combine POS and Cardlock for each business date before filtering outliers.
  const gradeVolumes = Object.create(null);
  for (const date of sampleDates) {
    const dailyVolumes = new Map(cardlockByDate.get(date)?.volumes);
    for (const { grade, volume } of posByDate.get(date) ?? []) {
      const tankGrade = getPosGrade(grade);
      dailyVolumes.set(tankGrade, (dailyVolumes.get(tankGrade) ?? 0) + (volume || 0));
    }
    for (const [grade, volume] of dailyVolumes) {
      if (volume <= 0) continue;
      gradeVolumes[grade] ??= [];
      gradeVolumes[grade].push(volume);
    }
  }

  const averages = Object.create(null);

  Object.keys(gradeVolumes).forEach((grade) => {
    let volumes = gradeVolumes[grade];

    if (volumes.length > 2) {
      // Need at least 3 points to detect an outlier effectively
      volumes = volumes.filter((val, index, self) => {
        const others = self.filter((_, i) => i !== index);
        const avgOfOthers = others.reduce((a, b) => a + b, 0) / others.length;

        const isTooLow = val < avgOfOthers * 0.5; // 50% below average
        const isTooHigh = val > avgOfOthers * 1.5; // 50% above average

        return !isTooLow && !isTooHigh;
      });
    }

    if (volumes.length > 0) {
      const finalVolumes = volumes.slice(0, 3);
      const sum = finalVolumes.reduce((a, b) => a + b, 0);
      averages[grade] = sum / finalVolumes.length;
    } else {
      averages[grade] = 0;
    }
  });

  return averages;
}

module.exports = { createFuelSalesEstimator, getAverageSales };
