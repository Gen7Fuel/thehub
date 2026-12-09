exports.up = async function (knex) {
  await knex.schema.alterTable('fuel_pricing_grades', (table) => {
    table.integer('sort_order').notNullable().defaultTo(999);
    table.check('sort_order >= 0', [], 'fuel_pricing_grades_sort_order_check');
  });
};

exports.down = async function (knex) {
  await knex.schema.alterTable('fuel_pricing_grades', (table) => {
    table.dropColumn('sort_order');
  });
};
