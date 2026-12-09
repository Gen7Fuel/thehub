// The legacy column remains populated for older readers and rollback.
const legacyNames = {
  REG: 'Regular', MID: 'Mid Grade', PNL: 'Premium',
  DSL: 'Diesel', DYED: 'Dyed Diesel', 'GAS-DYED': 'Dyed Premium',
};

const getCatalog = (db) => db('fuel_pricing_grades')
  .select('grade_id', 'name', 'color', 'legacy_code', 'active', 'sort_order')
  .orderBy(['sort_order', 'name', 'grade_id']);

function orderVerificationGrades(grades, catalog) {
  const positions = new Map(catalog.map(({ grade_id }, index) => [grade_id, index]));
  const position = ({ gradeId }) => positions.get(gradeId) ?? catalog.length;
  return [...grades].sort((left, right) => position(left) - position(right));
}
const lockCatalogOrder = (trx) => trx.raw('select pg_advisory_xact_lock(hashtext(?), 0)', ['fuel-pricing-grade-order']);
const legacyPriceGrade = (grade) => legacyNames[grade.legacy_code] ?? grade.grade_id;

function resolvePriceGrade(row, catalog) {
  return row.fuel_grade_id
    ? catalog.find(grade => grade.grade_id === row.fuel_grade_id)
    : catalog.find(grade => legacyPriceGrade(grade) === row.grade);
}

function validPrices(prices, grades) {
  if (!prices || typeof prices !== 'object' || Array.isArray(prices)) return false;
  const entries = Object.entries(prices);
  return entries.length > 0 && entries.every(([id, price]) =>
    typeof price === 'number' && Number.isFinite(price) && price >= 0 && price < 10 &&
    grades.some(grade => grade.grade_id === id));
}

const assignedGrades = (location, catalog) =>
  catalog.filter(grade => grade.active && location.availableGradeIds?.includes(grade.grade_id));

async function adoptLegacyCurrentPrices(trx, site, grades) {
  for (const grade of grades) {
    if (!grade.legacy_code) continue;
    await trx('fuel_current_price')
      .where({ site, grade: legacyPriceGrade(grade) })
      .whereNull('fuel_grade_id')
      .update({ fuel_grade_id: grade.grade_id });
  }
}

module.exports = { getCatalog, orderVerificationGrades, lockCatalogOrder, legacyPriceGrade, resolvePriceGrade, validPrices, assignedGrades, adoptLegacyCurrentPrices };
