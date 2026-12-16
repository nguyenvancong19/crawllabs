/**
 * Operation table: the single source for routing, validation and the OpenAPI document.
 *
 * Paths are OpenAPI templates relative to `API_PREFIX` (`/runs/{run_id}`). `params`/`query`/`headers`
 * hold flat objects of primitives; `body` is a registered JSON component validated by the API, while
 * `requestBody` is documentation-only for bodies the handler parses itself (YAML, multipart).
 */
import type { z } from "zod";

import type { MinRole } from "./common.ts";

export const API_PREFIX = "/api/v1";

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";
export type SuccessStatus = 200 | 201 | 202 | 204;
export type FlatObject = z.ZodObject<Record<string, z.ZodType>>;

export interface DocumentedBody {
  readonly required: boolean;
  readonly content: Readonly<Record<string, z.ZodType>>;
}

export interface Operation {
  readonly operationId: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly tag: string;
  readonly minRole: MinRole;
  readonly status?: SuccessStatus;
  readonly params?: FlatObject;
  readonly query?: FlatObject;
  readonly headers?: FlatObject;
  readonly body?: z.ZodType;
  readonly requestBody?: DocumentedBody;
  readonly response?: z.ZodType;
  readonly responseMediaType?: string;
  /** Extra or more specific response descriptions, e.g. `302` or a `409` error code list. */
  readonly responseNotes?: Readonly<Record<number, string>>;
  readonly extensions?: Readonly<Record<`x-${string}`, unknown>>;
}

/** Group helper: stamps the tag on each operation of one router-sized module. */
export function operations(tag: string, list: readonly Omit<Operation, "tag">[]): Operation[] {
  return list.map((op) => ({ ...op, tag }));
}
