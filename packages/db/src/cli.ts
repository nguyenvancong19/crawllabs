/** `migrate`: apply pending SQL migrations to DATABASE_URL. */
import pg from "pg";

import { migrate } from "./migrate.ts";

const DEFAULT_URL = "postgresql://sourcinghub:sourcinghub@localhost:56432/sourcinghub";

if (process.argv[2] !== "migrate") {
  process.stderr.write("Usage: cli.ts migrate\n");
  process.exit(2);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL || DEFAULT_URL });
await client.connect();
try {
  const applied = await migrate(client);
  process.stdout.write(applied.length > 0 ? `Applied: ${applied.join(", ")}\n` : "Database is up to date.\n");
} finally {
  await client.end();
}
