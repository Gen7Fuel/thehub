exports.up = async function (knex) {
  await knex.schema.alterTable('cash_account_columns', table => {
    table.boolean('is_physically_addable').notNullable().defaultTo(false);
  });
};

exports.down = async function (knex) {
  await knex.schema.alterTable('cash_account_columns', table => {
    table.dropColumn('is_physically_addable');
  });
};
