exports.up = async function (knex) {
  await knex.schema.alterTable('cash_account_entries', table => {
    table.boolean('is_manual_entry').notNullable().defaultTo(false);
  });

  // The original Add Entry API assigned this key format to manual postings.
  await knex('cash_account_entries')
    .whereRaw("posting_key ~* ('^cash-account:' || account_id::text || ':[0-9a-f-]{36}$')")
    .whereNull('reverses_entry_id')
    .update({ is_manual_entry: true });
};

exports.down = async function (knex) {
  await knex.schema.alterTable('cash_account_entries', table => {
    table.dropColumn('is_manual_entry');
  });
};
