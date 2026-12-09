exports.up = async function (knex) {
  await knex.schema.alterTable('fuel_pricing_grades', (table) => {
    table.string('previous_grade_id', 32).nullable().unique();
  });
};

exports.down = async function (knex) {
  await knex.schema.alterTable('fuel_pricing_grades', (table) => {
    table.dropColumn('previous_grade_id');
  });
};
