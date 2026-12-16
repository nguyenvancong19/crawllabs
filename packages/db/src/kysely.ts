import { Kysely, PostgresDialect, type Transaction } from "kysely";
import type pg from "pg";

import type { DB } from "./schema.ts";

export type Db = Kysely<DB>;
export type Tx = Transaction<DB>;
/** Anything that can run a query: the root handle or an open transaction. */
export type Executor = Db | Tx;

/** Typed query builder over a pool from `createPool` (search_path already points at the app schema). */
export function createDb(pool: pg.Pool): Db {
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
