exports.up = async function (knex) {
  await knex.raw(`
    CREATE TABLE safesheet_ledger (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      site_id text NOT NULL,
      entry_type text NOT NULL CHECK (
        entry_type IN ('initial_balance', 'cash_in', 'expense_out', 'bank_deposit')
      ),
      amount_cents bigint NOT NULL,
      business_date date NOT NULL,
      effective_at timestamptz NOT NULL,
      occurred_at timestamptz,
      assigned_date date,
      description text NOT NULL,
      deposit_slip_key text,
      source_type text NOT NULL,
      source_key text NOT NULL,
      source_revision bigint NOT NULL DEFAULT 1 CHECK (source_revision > 0),
      posting_key text NOT NULL UNIQUE,
      reverses_entry_id bigint UNIQUE REFERENCES safesheet_ledger (id),
      reversed_by_entry_id bigint REFERENCES safesheet_ledger (id),
      recorded_at timestamptz NOT NULL DEFAULT now(),
      recorded_by text,
      legacy_entry_id text,
      CHECK (reverses_entry_id <> id),
      CHECK (entry_type <> 'initial_balance' OR reverses_entry_id IS NULL)
    );

    CREATE UNIQUE INDEX safesheet_ledger_initial_balance_idx
      ON safesheet_ledger (site_id) WHERE entry_type = 'initial_balance';
    CREATE INDEX safesheet_ledger_effective_order_idx
      ON safesheet_ledger (site_id, business_date, effective_at, id);
    CREATE INDEX safesheet_ledger_source_idx
      ON safesheet_ledger (source_type, source_key, source_revision);

    CREATE FUNCTION link_safesheet_reversal() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      UPDATE safesheet_ledger
      SET reversed_by_entry_id = NEW.id
      WHERE id = NEW.reverses_entry_id;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER safesheet_ledger_link_reversal
      AFTER INSERT ON safesheet_ledger
      FOR EACH ROW WHEN (NEW.reverses_entry_id IS NOT NULL)
      EXECUTE FUNCTION link_safesheet_reversal();
  `);
};

exports.down = async function (knex) {
  await knex.schema.dropTable('safesheet_ledger');
  await knex.raw('DROP FUNCTION link_safesheet_reversal()');
};
