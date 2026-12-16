import { describe, expect, it } from "vitest";
import { OPERATIONS, openapiDocument, RunCreate } from "../src/index.ts";

const doc = openapiDocument(OPERATIONS);
const schemas = doc.components.schemas as Record<string, Record<string, unknown>>;
const op = (path: string, method: string) => doc.paths[`/api/v1${path}`]![method] as Record<string, unknown>;

describe("components", () => {
  it("renders request bodies in input mode and responses in output mode", () => {
    expect(schemas.RunCreate!.required).toEqual(["brand_keys", "city_key", "supplier_types"]);
    expect(schemas.RunCreate!.additionalProperties).toBe(false);
    expect(schemas.QueryCounts!.required).toEqual(["total", "ok", "error", "blocked", "waiting", "pending"]);
  });

  it("strips converter noise", () => {
    const text = JSON.stringify(doc);

    expect(text).not.toContain("$schema");
    expect(text).not.toContain("#/$defs/");
    expect(text).not.toContain(String(Number.MAX_SAFE_INTEGER));
    expect(JSON.stringify(schemas.UserOut)).not.toContain("pattern");
  });

  it("lets problem details carry extension members", () => {
    expect(schemas.Problem!.additionalProperties).toEqual({});
  });
});

describe("operations", () => {
  it("documents parameters with their requiredness and description", () => {
    const parameters = op("/runs", "get").parameters as { name: string; required: boolean; description?: string }[];
    const byName = Object.fromEntries(parameters.map((p) => [p.name, p]));

    expect(byName.limit).toMatchObject({ required: false });
    expect(byName.cursor!.description).toBe("Con trỏ phân trang (opaque)");
    expect((op("/runs/{run_id}", "get").parameters as { required: boolean }[])[0]!.required).toBe(true);
  });

  it("references components and wraps arrays", () => {
    const created = op("/runs", "post");
    const listed = op("/users", "get");

    expect(created.requestBody).toEqual({
      required: true,
      content: { "application/json": { schema: { $ref: "#/components/schemas/RunCreate" } } },
    });
    expect(JSON.stringify(listed.responses)).toContain('{"type":"array","items":{"$ref":"#/components/schemas/UserOut"}}');
  });

  it("adds problem responses, notes and extensions", () => {
    const content = op("/evidence/{evidence_id}/content", "get").responses as Record<string, { description: string }>;
    const claim = op("/human-tasks/{task_id}/claim", "post").responses as Record<string, { description: string }>;

    expect(Object.keys(content)).toEqual(expect.arrayContaining(["200", "302", "400", "401", "403", "404", "409", "422", "501"]));
    expect(claim["409"]!.description).toContain("ALREADY_CLAIMED");
    expect(op("/vnc/authorize", "get")["x-internal"]).toBeDefined();
    expect(op("/browser-profiles/{profile_id}/{action}", "post")["x-admin-actions"]).toEqual([
      "backup", "disable", "enable", "start", "stop",
    ]);
  });

  it("documents YAML, multipart and SSE media types", () => {
    const validate = op("/configs/{kind}/validate", "post").requestBody as { content: object };
    const upload = op("/uploads", "post").requestBody as { content: object };
    const stream = (op("/events", "get").responses as Record<string, { content: object }>)["200"]!;

    expect(Object.keys(validate.content)).toEqual(["application/json", "application/yaml"]);
    expect(Object.keys(upload.content)).toEqual(["multipart/form-data"]);
    expect(Object.keys(stream.content)).toEqual(["text/event-stream"]);
  });

  it("omits the body of 204 responses", () => {
    const responses = op("/auth/logout", "post").responses as Record<string, object>;

    expect(responses["204"]).toEqual({ description: "Successful Response" });
  });

  it("rejects unknown fields on request bodies", () => {
    const body = { brand_keys: ["a"], city_key: "c", supplier_types: ["t"] };

    expect(RunCreate.safeParse(body).success).toBe(true);
    expect(RunCreate.safeParse({ ...body, extra: 1 }).success).toBe(false);
  });
});

it("validates per-source query limits at the API boundary", () => {
  const body = { brand_keys: ["a"], city_key: "c", supplier_types: ["t"] };
  expect(RunCreate.parse(body).max_queries_per_source).toBe(100);
  expect(RunCreate.parse(body).unlimited_serp_queries).toBe(true);
  expect(RunCreate.parse({ ...body, unlimited_serp_queries: false }).unlimited_serp_queries).toBe(false);
  expect(RunCreate.parse({ ...body, serp_limits: { depth_by_source: { baidu: 500, bing_cn: 100 }, allocation: "per_query" } }).serp_limits?.depth_by_source).toEqual({ baidu: 500, bing_cn: 100 });
  expect(RunCreate.parse({ ...body, max_queries_per_source: 500 }).max_queries_per_source).toBe(500);
  for (const value of [0, 501, 1.5]) expect(RunCreate.safeParse({ ...body, max_queries_per_source: value }).success).toBe(false);
});
