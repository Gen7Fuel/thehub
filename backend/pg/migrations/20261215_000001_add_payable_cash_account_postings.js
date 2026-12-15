exports.up = async function (knex) {
  await knex.raw(`
    ALTER TABLE cash_account_entries
      ADD COLUMN payable_id text;
    CREATE INDEX cash_account_entries_payable_idx ON cash_account_entries (payable_id)
      WHERE payable_id IS NOT NULL;
  `);
};

exports.down = async function (knex) {
  await knex.raw(`
    DROP INDEX cash_account_entries_payable_idx;
    ALTER TABLE cash_account_entries DROP COLUMN payable_id;
  `);
};
