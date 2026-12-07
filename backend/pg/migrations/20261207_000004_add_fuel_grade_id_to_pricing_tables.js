const pricingTables = ['fuel_price_logs', 'fuel_current_price'];

exports.up = async function (knex) {
  for (const name of pricingTables) {
    await knex.schema.alterTable(name, (table) => {
      table.string('fuel_grade_id', 32).nullable();
    });
  }
};

exports.down = async function (knex) {
  for (const name of pricingTables) {
    await knex.schema.alterTable(name, (table) => {
      table.dropColumn('fuel_grade_id');
    });
  }
};
