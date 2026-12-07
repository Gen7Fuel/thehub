const tableName = 'fuel_pricing_grades';
const legacyCodes = ['REG', 'MID', 'PNL', 'DSL', 'DYED', 'GAS-DYED'];

exports.up = async function (knex) {
  await knex.schema.alterTable(tableName, (table) => {
    table.string('legacy_code', 32).nullable().unique();
  });
  await knex.raw(`
    ALTER TABLE fuel_pricing_grades
    ALTER COLUMN grade_id SET DEFAULT upper(replace(gen_random_uuid()::text, '-', ''))
  `);
  // Preserve any IDs already referenced by locations or price records.
  await knex(tableName).whereIn('grade_id', legacyCodes).update({ legacy_code: knex.ref('grade_id') });
};

exports.down = async function (knex) {
  await knex.raw('ALTER TABLE fuel_pricing_grades ALTER COLUMN grade_id DROP DEFAULT');
  await knex.schema.alterTable(tableName, (table) => {
    table.dropColumn('legacy_code');
  });
};
