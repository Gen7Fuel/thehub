exports.up = async function (knex) {
  await knex.schema.alterTable('fuel_current_price', (table) => {
    table.unique(['site', 'fuel_grade_id']);
    table.dropChecks('fuel_current_price_grade_check');
  });
  await knex.schema.alterTable('fuel_price_logs', (table) => {
    table.dropChecks('fuel_price_logs_grade_check');
  });
};

// Once arbitrary catalog grades have been published, restoring the original checks
// requires a coordinated data rollback. Application rollback can keep this schema.
exports.down = async function (knex) {
  const legacyGrades = "grade IN ('Regular', 'Premium', 'Diesel', 'Dyed Diesel', 'Mid Grade', 'Dyed Premium')";
  await knex.schema.alterTable('fuel_price_logs', (table) => {
    table.check(legacyGrades, [], 'fuel_price_logs_grade_check');
  });
  await knex.schema.alterTable('fuel_current_price', (table) => {
    table.check(legacyGrades, [], 'fuel_current_price_grade_check');
    table.dropUnique(['site', 'fuel_grade_id']);
  });
};
