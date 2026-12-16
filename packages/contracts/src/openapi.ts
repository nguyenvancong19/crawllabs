/** Builds the OpenAPI 3.1 document from the operation table and registered zod components. */
import { z } from "zod";

import { INPUT_COMPONENTS } from "./common.ts";
import { API_PREFIX, type FlatObject, type Operation } from "./operation.ts";

type Json = Record<string, unknown>;
type Io = "input" | "output";

const COMPONENTS = "#/components/schemas/";
const PROBLEM_MEDIA_TYPE = "application/problem+json";
const DEFS = "#/$defs/";
const PROBLEM_STATUSES: Readonly<Record<number, string>> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  422: "Unprocessable Entity",
  501: "Not Implemented",
};
const SAFE_INT = Number.MAX_SAFE_INTEGER;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const uri = (id: string) => `${COMPONENTS}${id}`;

/** Drops converter noise: `$schema`/`$id`, regexes behind a `format`, and ±MAX_SAFE_INTEGER bounds of `z.int()`. */
function clean(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(clean);
  if (!isObject(node)) return node;
  const out: Json = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "$schema" || key === "$id") continue;
    if (key === "pattern" && typeof node.format === "string") continue;
    if ((key === "minimum" && value === -SAFE_INT) || (key === "maximum" && value === SAFE_INT)) continue;
    if (key === "$ref" && typeof value === "string" && value.startsWith(DEFS)) {
      out[key] = uri(value.slice(DEFS.length));
    } else if (key === "properties" && isObject(value)) {
      out[key] = Object.fromEntries(Object.entries(value).map(([name, schema]) => [name, clean(schema)]));
    } else {
      out[key] = clean(value);
    }
  }
  return out;
}

function componentSchemas(): Json {
  const convert = (io: Io) =>
    z.toJSONSchema(z.globalRegistry, { uri, io, unrepresentable: "any" }).schemas as Record<string, unknown>;
  const output = convert("output");
  const input = convert("input");
  return Object.fromEntries(
    Object.keys(output)
      .sort()
      .map((id) => [id, clean(INPUT_COMPONENTS.has(id) ? input[id] : output[id])]),
  );
}

/** JSON Schema for a route-level schema; registered components become `$ref`s. */
function schemaFor(schema: z.ZodType, io: Io, components: Json): Json {
  const id = z.globalRegistry.get(schema)?.id;
  if (id) return { $ref: uri(id) };
  const { $defs = {}, ...json } = z.toJSONSchema(schema, { io, unrepresentable: "any" }) as Json & { $defs?: Json };
  const unknown = Object.keys($defs).filter((name) => !(name in components));
  if (unknown.length > 0) throw new Error(`Unregistered nested schemas: ${unknown.join(", ")}`);
  return clean(json) as Json;
}

function parameters(location: "path" | "query" | "header", object: FlatObject | undefined, components: Json): Json[] {
  if (!object) return [];
  return Object.entries(object.shape).map(([name, field]) => {
    const schema = schemaFor(field, "input", components);
    const description = typeof schema.description === "string" ? { description: schema.description } : {};
    return { in: location, name, required: !field.safeParse(undefined).success, schema, ...description };
  });
}

function requestBody(op: Operation, components: Json): Json | undefined {
  const content = op.body ? { "application/json": op.body } : op.requestBody?.content;
  if (!content) return undefined;
  return {
    required: op.body ? true : op.requestBody!.required,
    content: Object.fromEntries(
      Object.entries(content).map(([media, schema]) => [media, { schema: schemaFor(schema, "input", components) }]),
    ),
  };
}

function responses(op: Operation, components: Json): Json {
  const status = op.status ?? 200;
  const notes = op.responseNotes ?? {};
  const out: Json = {};
  const body = op.response && status !== 204 ? op.response : undefined;
  out[status] = {
    description: notes[status] ?? "Successful Response",
    ...(body && { content: { [op.responseMediaType ?? "application/json"]: { schema: schemaFor(body, "output", components) } } }),
  };
  for (const [code, text] of Object.entries(PROBLEM_STATUSES)) {
    out[code] = {
      description: notes[Number(code)] ?? text,
      content: { [PROBLEM_MEDIA_TYPE]: { schema: { $ref: uri("Problem") } } },
    };
  }
  for (const [code, text] of Object.entries(notes)) out[code] ??= { description: text };
  return out;
}

function summary(operationId: string): string {
  return operationId
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function operationObject(op: Operation, components: Json): Json {
  const params = [
    ...parameters("path", op.params, components),
    ...parameters("query", op.query, components),
    ...parameters("header", op.headers, components),
  ];
  const body = requestBody(op, components);
  return {
    operationId: op.operationId,
    summary: summary(op.operationId),
    tags: [op.tag],
    ...(params.length > 0 && { parameters: params }),
    ...(body && { requestBody: body }),
    responses: responses(op, components),
    "x-min-role": op.minRole,
    ...op.extensions,
  };
}

export interface OpenApiDocument extends Json {
  readonly openapi: string;
  readonly paths: Record<string, Record<string, Json>>;
  readonly components: { readonly schemas: Json };
}

export function openapiDocument(ops: readonly Operation[]): OpenApiDocument {
  const components = componentSchemas();
  const paths: Record<string, Record<string, Json>> = {};
  for (const op of ops) {
    const path = `${API_PREFIX}${op.path}`;
    paths[path] = { ...paths[path], [op.method]: operationObject(op, components) };
  }
  return {
    openapi: "3.1.0",
    info: { title: "AI Supplier Sourcing API", version: "1.0.0" },
    paths,
    components: { schemas: components },
  };
}
