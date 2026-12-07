exports.up = async function (knex) {
  await knex.schema.createTable('fuel_pricing_grades', (table) => {
    table.string('grade_id', 32).primary();
    table.string('name', 80).notNullable();
    table.string('short_name', 16).notNullable();
    table.string('color', 7).notNullable();
    table.boolean('active').notNullable().defaultTo(true);
    table.boolean('dashboard_visibility').notNullable().defaultTo(true);
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.check("grade_id ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$'");
    table.check("color ~* '^#[0-9a-f]{6}$'");
    table.check("length(trim(name)) > 0 AND length(trim(short_name)) > 0");
  });
};

exports.down = async function (knex) {
  await knex.schema.dropTable('fuel_pricing_grades');
};
