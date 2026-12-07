const existingGrades = "'Regular', 'Premium', 'Diesel', 'Dyed Diesel', 'Mid Grade'";
const pricingTables = ["fuel_current_price", "fuel_price_logs"];

async function replaceGradeChecks(knex, grades) {
  for (const table of pricingTables) {
    const constraint = `${table}_grade_check`;
    await knex.raw(
      `ALTER TABLE ?? DROP CONSTRAINT ??, ADD CONSTRAINT ?? CHECK (grade IN (${grades}))`,
      [table, constraint, constraint],
    );
  }
}

exports.up = async function (knex) {
  await replaceGradeChecks(knex, `${existingGrades}, 'Dyed Premium'`);
  // A location can schedule its first price before it has a published price.
  await knex.raw("ALTER TABLE fuel_current_price ALTER COLUMN price DROP NOT NULL");
};

exports.down = async function (knex) {
  await replaceGradeChecks(knex, existingGrades);
  await knex.raw("ALTER TABLE fuel_current_price ALTER COLUMN price SET NOT NULL");
};
