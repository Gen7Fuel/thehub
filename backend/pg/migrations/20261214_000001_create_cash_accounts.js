exports.up = async function (knex) {
  await knex.raw(`
    CREATE TABLE cash_accounts (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      site_id text NOT NULL CHECK (site_id ~ '^[0-9a-f]{24}$'),
      name text NOT NULL CHECK (btrim(name) <> ''),
      opening_balance_cents bigint NOT NULL DEFAULT 0,
      opening_balance_set_at timestamptz,
      opening_balance_set_by text,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      created_by text NOT NULL,
      CHECK ((opening_balance_set_at IS NULL) = (opening_balance_set_by IS NULL)),
      CHECK (opening_balance_set_at IS NOT NULL OR opening_balance_cents = 0)
    );

    CREATE UNIQUE INDEX cash_accounts_site_name_idx ON cash_accounts (site_id, lower(btrim(name)));

    CREATE TABLE cash_account_columns (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id bigint NOT NULL REFERENCES cash_accounts (id),
      name text NOT NULL CHECK (btrim(name) <> ''),
      balance_effect text NOT NULL CHECK (balance_effect IN ('in', 'out', 'none')),
      proof_required boolean NOT NULL DEFAULT false,
      display_order integer NOT NULL DEFAULT 0 CHECK (display_order >= 0),
      is_active boolean NOT NULL DEFAULT true,
      UNIQUE (account_id, id)
    );

    CREATE UNIQUE INDEX cash_account_columns_name_idx ON cash_account_columns (account_id, lower(btrim(name)));
    CREATE INDEX cash_account_columns_order_idx ON cash_account_columns (account_id, display_order, id);

    CREATE TABLE cash_account_entries (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id bigint NOT NULL REFERENCES cash_accounts (id),
      account_column_id bigint NOT NULL,
      amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
      balance_delta_cents bigint NOT NULL CHECK (balance_delta_cents IN (0, amount_cents, -amount_cents)),
      description text NOT NULL DEFAULT '',
      proof_file_key text CHECK (btrim(proof_file_key) <> ''),
      business_date date NOT NULL,
      effective_at timestamptz NOT NULL,
      occurred_at timestamptz,
      assigned_date date,
      posting_key text NOT NULL UNIQUE CHECK (btrim(posting_key) <> ''),
      reverses_entry_id bigint UNIQUE,
      recorded_at timestamptz NOT NULL DEFAULT now(),
      recorded_by text NOT NULL,
      FOREIGN KEY (account_id, account_column_id) REFERENCES cash_account_columns (account_id, id),
      UNIQUE (account_id, account_column_id, id),
      FOREIGN KEY (account_id, account_column_id, reverses_entry_id)
        REFERENCES cash_account_entries (account_id, account_column_id, id),
      CHECK (reverses_entry_id <> id)
    );

    CREATE INDEX cash_account_entries_order_idx
      ON cash_account_entries (account_id, business_date, effective_at, id);

    CREATE FUNCTION protect_cash_account_opening_balance() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.opening_balance_set_at IS NOT NULL AND
        (NEW.opening_balance_cents, NEW.opening_balance_set_at, NEW.opening_balance_set_by)
        IS DISTINCT FROM
        (OLD.opening_balance_cents, OLD.opening_balance_set_at, OLD.opening_balance_set_by)
      THEN
        RAISE EXCEPTION 'The opening balance has already been set' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER cash_accounts_protect_opening_balance
      BEFORE UPDATE OF opening_balance_cents, opening_balance_set_at, opening_balance_set_by ON cash_accounts
      FOR EACH ROW EXECUTE FUNCTION protect_cash_account_opening_balance();
  `);
};

exports.down = async function (knex) {
  await knex.schema.dropTable('cash_account_entries');
  await knex.schema.dropTable('cash_account_columns');
  await knex.schema.dropTable('cash_accounts');
  await knex.raw('DROP FUNCTION protect_cash_account_opening_balance()');
};
