# Hub PostgreSQL migrations

1. Create a Knex migration in [`migrations/`](migrations/) using the existing timestamped filename convention. Choose a filename that sorts after all existing migrations and leave existing files intact.
2. Review whether the migration can run in a transaction while the current API, worker, and scheduler are serving. The previous images must also work with the new schema if the deployer rolls back, including after the candidate has written data. Check the migration's locks and runtime against the deployer's 3-second lock timeout and 15-second statement timeout.
3. For eligible migrations, append the exact filename, including `.js`, to [`online-migrations.json`](online-migrations.json) in the same PR. Creating a standalone table is a typical candidate. Use a coordinated release for incompatible schema changes, long backfills, or migrations that must run outside a transaction.
4. Test on disposable PostgreSQL with the previous migrations already applied. From `backend/`, run `node scripts/pg-migrate.js --online <filename.js>` against that database. Confirm the schema and the corresponding row in `knex_migrations`. Rerun the command to verify that it reports the database is up to date. If the release adds multiple approved migrations, pass their filenames in sorted order.

The JSON file records approval for automatic VM rollout. Knex records which migrations have run in `knex_migrations`. See the [Azure release runbook](../../infra/vm/AZURE_RELEASE.md#online-postgresql-migrations) for deployment and recovery.
