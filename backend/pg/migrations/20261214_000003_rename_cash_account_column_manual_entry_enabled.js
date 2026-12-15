exports.up = async function (knex) {
  await knex.raw('ALTER TABLE cash_account_columns RENAME COLUMN is_physically_addable TO manual_entry_enabled');
};

exports.down = async function (knex) {
  await knex.raw('ALTER TABLE cash_account_columns RENAME COLUMN manual_entry_enabled TO is_physically_addable');
};
