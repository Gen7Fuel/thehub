const path = require("path");
const { getPg, buildPgConfig } = require("../config/pg");

const run = async () => {
  const pg = getPg();
  const cfg = buildPgConfig();

  // Ensure migrations directory is resolved from backend/ root when invoked anywhere
  const migrationsDir = path.resolve(__dirname, "..", "pg", "migrations");
  pg.client.config.migrations = {
    ...(cfg.migrations || {}),
    directory: migrationsDir,
  };

  try {
    const [mode, ...approved] = process.argv.slice(2);
    const options = {
      directory: migrationsDir,
      tableName: (cfg.migrations && cfg.migrations.tableName) || "knex_migrations",
    };
    if (mode !== undefined) {
      const onlineMigrations = require("../pg/online-migrations.json");
      if (mode !== "--online" || approved.length === 0 || new Set(approved).size !== approved.length ||
          approved.some((name) => !onlineMigrations.includes(name))) {
        throw new Error("Expected an approved list of online migrations.");
      }
      const [completed, pending] = await pg.migrate.list(options);
      const pendingNames = pending.map(({ file }) => file);
      const applied = new Set(completed.map(({ name }) => name));
      const expected = approved.filter((name) => !applied.has(name));
      if (pendingNames.length !== expected.length ||
          pendingNames.some((name, index) => name !== expected[index])) {
        throw new Error("Pending migrations differ from the approved online release.");
      }
      for (const name of expected) {
        if (require(path.join(migrationsDir, name)).config?.transaction === false) {
          throw new Error("Online migrations must run in a transaction.");
        }
      }
    }
    const [batchNo, log] = await pg.migrate.latest(options);

    if (log.length === 0) {
      console.log("Postgres migrations: already up to date");
    } else {
      console.log(`Postgres migrations batch ${batchNo} applied:`);
      for (const file of log) console.log(`- ${file}`);
    }
  } finally {
    await pg.destroy();
  }
};

run().catch((err) => {
  console.error("Postgres migrations failed:", err);
  process.exit(1);
});

