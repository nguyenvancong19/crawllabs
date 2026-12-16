/**
 * Zod as Fastify's validator. Path, query and header values arrive as strings, so they are coerced
 * by the declared type (integer/number, boolean) before parsing, as FastAPI did.
 */
import type { FastifySchemaCompiler } from "fastify";
import type { z } from "zod";

export interface FieldIssue {
  readonly instancePath: string;
  readonly message: string;
  readonly params: { readonly path: readonly (string | number)[] };
}

const WRAPPERS = new Set(["optional", "nullable", "default", "prefault", "readonly", "catch"]);
const NUMBER = /^-?\d+(?:\.\d+)?$/;
const BOOLEANS: Readonly<Record<string, boolean>> = { true: true, "1": true, false: false, "0": false };

function baseType(schema: z.ZodType): string {
  let current = schema;
  while (WRAPPERS.has(current.def.type)) current = (current.def as unknown as { innerType: z.ZodType }).innerType;
  return current.def.type;
}

function coerce(schema: z.ZodType, value: unknown): unknown {
  if (typeof value !== "string") return value;
  const type = baseType(schema);
  if (type === "number" && NUMBER.test(value)) return Number(value);
  if (type === "boolean" && Object.hasOwn(BOOLEANS, value)) return BOOLEANS[value];
  return value;
}

function coerceObject(schema: z.ZodType, data: unknown): unknown {
  if (schema.def.type !== "object" || typeof data !== "object" || data === null) return data;
  const shape = (schema as z.ZodObject).shape as Record<string, z.ZodType>;
  // Own keys only: `constructor`, `__proto__`… must not resolve to Object.prototype members.
  return Object.fromEntries(
    Object.entries(data as Record<string, unknown>).map(([key, value]) => [
      key,
      Object.hasOwn(shape, key) ? coerce(shape[key]!, value) : value,
    ]),
  );
}

function toIssues(error: z.ZodError): FieldIssue[] {
  return error.issues.map((issue) => ({
    instancePath: `/${issue.path.map(String).join("/")}`,
    message: issue.message,
    params: { path: issue.path.filter((part): part is string | number => typeof part !== "symbol") },
  }));
}

export const zodValidatorCompiler: FastifySchemaCompiler<z.ZodType> = ({ schema, httpPart }) => {
  const fromStrings = httpPart !== "body";
  return (data: unknown) => {
    const result = schema.safeParse(fromStrings ? coerceObject(schema, data) : data);
    if (!result.success) return { error: toIssues(result.error) as unknown as Error };
    // Header schemas list only the headers an operation reads; keep the rest of the request headers.
    const value = httpPart === "headers" ? { ...(data as object), ...(result.data as object) } : result.data;
    return { value };
  };
};
