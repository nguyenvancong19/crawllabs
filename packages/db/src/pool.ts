import pg from "pg";

export interface DbOptions {
  readonly databaseUrl: string;
  readonly schema: string;
  /** Idle clients emit errors when the server restarts; without a listener the process crashes. */
  readonly onError: (error: Error) => void;
  readonly max?: number;
  readonly connectTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;

/** Pool whose sessions resolve unqualified names in the app schema first, then `public`. */
export function createPool({
  databaseUrl,
  schema,
  onError,
  max = 10,
  connectTimeoutMs = 5_000,
  statementTimeoutMs = 30_000,
}: DbOptions): pg.Pool {
  if (!IDENTIFIER.test(schema)) throw new Error(`Invalid schema name: ${schema}`);
  const options = [
    `-c search_path=${schema},public`,
    `-c statement_timeout=${Math.trunc(statementTimeoutMs)}`,
    `-c idle_in_transaction_session_timeout=${IDLE_IN_TRANSACTION_TIMEOUT_MS}`,
  ].join(" ");
  const pool = new pg.Pool({ connectionString: databaseUrl, max, connectionTimeoutMillis: connectTimeoutMs, options });
  pool.on("error", onError);
  // Errors on a checked-out client do not reach the pool listener; without this they crash the process.
  pool.on("connect", (client) => client.on("error", onError));
  return pool;
}
