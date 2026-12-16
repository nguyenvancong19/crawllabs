/**
 * Versioned configuration over HTTP (SAD 08 §8.3 "Cấu hình", SAD 07 §7.3): JSON or YAML bodies,
 * validation per kind with field paths, a JSON Patch (RFC 6902) diff against the active version,
 * and JSON Schema for form hints. Infrastructure kinds are admin-only (SAD 08 §8.2).
 */
import type { ConfigCreated, ConfigVersionBody, ConfigVersionOut, JsonPatchOp, ProblemFieldError } from "@sourcinghub/contracts";
import {
  brandsWithoutChineseName,
  brandTermConflicts,
  budgetConfigSchema,
  classifyConfigSchema,
  keywordsConfigSchema,
  llmConfigSchema,
  notifyConfigSchema,
  riskConfigSchema,
  scoringConfigSchema,
  sourcesConfigSchema,
  type KeywordsConfig,
} from "@sourcinghub/core";
import {
  activateConfigVersion,
  activeConfigVersions,
  getConfigVersionInfo,
  listConfigVersions,
  saveConfigVersion,
  type ConfigKind,
  type ConfigVersionInfo,
} from "@sourcinghub/db";
import { exportConfigSchema } from "@sourcinghub/export";
import fastJsonPatch from "fast-json-patch";
import type { FastifyRequest } from "fastify";
import { parse } from "yaml";
import { z } from "zod";

import { currentUser, requireRole } from "../auth/authorize.ts";
import { activeConfigBody, type AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import type { Handlers } from "../http/routes.ts";
import { iso, notFound } from "./format.ts";

/** Same table as the worker's run-config (the worker parses the pinned versions with it). */
export const CONFIG_SCHEMAS: Readonly<Record<ConfigKind, z.ZodType>> = {
  keywords: keywordsConfigSchema,
  sources: sourcesConfigSchema,
  llm: llmConfigSchema,
  classify: classifyConfigSchema,
  risk: riskConfigSchema,
  scoring: scoringConfigSchema,
  export: exportConfigSchema,
  budget: budgetConfigSchema,
  notify: notifyConfigSchema,
};

/** Kinds that hold infrastructure, spend or delivery settings: admin only. */
export const ADMIN_KINDS: ReadonlySet<ConfigKind> = new Set(["sources", "llm", "budget", "notify"]);
const MAX_BODY_CHARS = 512 * 1024;

const versionOut = (v: ConfigVersionInfo): z.infer<typeof ConfigVersionOut> => ({
  id: v.id,
  kind: v.kind,
  schema_ver: v.schemaVer,
  sha256: v.sha256,
  is_active: v.isActive,
  note: v.note,
  created_by: v.createdBy,
  created_at: iso(v.createdAt),
});

/** The request body as an object: JSON as parsed by Fastify, YAML as text. */
function bodyObject(request: FastifyRequest): Record<string, unknown> {
  let body = request.body;
  if (typeof body === "string") {
    if (body.length > MAX_BODY_CHARS) throw new ApiError(413, "Cấu hình quá lớn.");
    try {
      body = parse(body, { maxAliasCount: 50 });
    } catch (error) {
      throw new ApiError(422, `YAML không hợp lệ: ${(error as Error).message}`, "INVALID_YAML", {
        errors: [{ path: "body", message: (error as Error).message }],
      });
    }
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ApiError(422, "Cấu hình phải là một object (JSON hoặc YAML).", "INVALID_INPUT", { errors: [{ path: "body", message: "Cần object" }] });
  }
  return body as Record<string, unknown>;
}

function validate(kind: ConfigKind, body: Record<string, unknown>): ProblemFieldError[] {
  const result = CONFIG_SCHEMAS[kind].safeParse(body);
  if (result.success) {
    if (kind !== "keywords") return [];
    // Searches are Chinese: an English-only brand name finds unrelated pages.
    const keywords = result.data as KeywordsConfig;
    const conflicts = brandTermConflicts(keywords).map(({ term, brands }) => ({
      path: `body.brands.${brands[1]}.aliases`,
      message: `“${term}” đang là tên nhận diện của cả ${brands.join(" và ")} — chuyển sang context_aliases hoặc bỏ ở một brand.`,
    }));
    return [
      ...brandsWithoutChineseName(keywords).map((key) => ({
        path: `body.brands.${key}.name_cn`,
        message: "name_cn phải là tên tiếng Trung của brand (có chữ Hán), ví dụ 花知晓; brand không có tên Trung thì đặt latin_name_only: true.",
      })),
      ...conflicts,
    ];
  }
  return result.error.issues.map((issue) => ({ path: ["body", ...issue.path.map(String)].join("."), message: issue.message }));
}

async function diffAgainstActive(ctx: AppContext, kind: ConfigKind, body: Record<string, unknown>): Promise<z.infer<typeof JsonPatchOp>[]> {
  const active = (await activeConfigBody(ctx.db, kind)) ?? {};
  return fastJsonPatch.compare(active, body) as z.infer<typeof JsonPatchOp>[];
}

function guardKind(request: FastifyRequest, kind: ConfigKind): void {
  if (ADMIN_KINDS.has(kind)) requireRole(request, "admin", `Chỉ admin được sửa cấu hình "${kind}".`);
}

export function configHandlers(ctx: AppContext): Handlers {
  return {
    get_active_configs: async () => Object.fromEntries((await activeConfigVersions(ctx.db)).map((v) => [v.kind, versionOut(v)])),

    list_config_versions: async (request) => {
      const { kind } = request.params as { kind: ConfigKind };
      return (await listConfigVersions(ctx.db, kind)).map(versionOut);
    },

    get_config_version: async (request): Promise<z.infer<typeof ConfigVersionBody>> => {
      const { kind, version_id: id } = request.params as { kind: ConfigKind; version_id: number };
      // Delivery settings (webhook endpoints, chat ids) are visible to admins only.
      if (kind === "notify") requireRole(request, "admin", "Chỉ admin được xem cấu hình thông báo.");
      const version = await getConfigVersionInfo(ctx.db, id);
      if (!version || version.kind !== kind) notFound(`version #${id} của cấu hình ${kind}`);
      return { ...versionOut(version), body: version.body as Record<string, unknown> };
    },

    validate_config: async (request) => {
      const { kind } = request.params as { kind: ConfigKind };
      // The diff shows the active body: same visibility rule as reading it.
      if (kind === "notify") requireRole(request, "admin", "Chỉ admin được xem cấu hình thông báo.");
      const body = bodyObject(request);
      const errors = validate(kind, body);
      return { valid: errors.length === 0, errors: errors.length > 0 ? errors : null, diff: await diffAgainstActive(ctx, kind, body) };
    },

    create_config_version: async (request): Promise<z.infer<typeof ConfigCreated>> => {
      const { kind } = request.params as { kind: ConfigKind };
      const { activate } = request.query as { activate: boolean };
      guardKind(request, kind);
      const body = bodyObject(request);
      const errors = validate(kind, body);
      if (errors.length > 0) throw new ApiError(422, `Cấu hình ${kind} không hợp lệ.`, "INVALID_CONFIG", { errors });
      const diff = await diffAgainstActive(ctx, kind, body);
      const saved = await ctx.db.transaction().execute((tx) => saveConfigVersion(tx, kind, body, { activate, createdBy: currentUser(request).id }));
      const info = (await getConfigVersionInfo(ctx.db, saved.id))!;
      return { id: saved.id, sha256: saved.sha256, is_active: info.isActive, diff };
    },

    activate_config_version: async (request) => {
      const { kind, version_id: id } = request.params as { kind: ConfigKind; version_id: number };
      guardKind(request, kind);
      const version = await getConfigVersionInfo(ctx.db, id);
      if (!version || version.kind !== kind) notFound(`version #${id} của cấu hình ${kind}`);
      const errors = validate(kind, version.body as Record<string, unknown>);
      if (errors.length > 0) throw new ApiError(422, "Version này không còn hợp lệ với schema hiện tại.", "INVALID_CONFIG", { errors });
      await ctx.db.transaction().execute((tx) => activateConfigVersion(tx, kind, id));
      return versionOut((await getConfigVersionInfo(ctx.db, id))!);
    },

    get_config_schema: async (request) => {
      const { kind } = request.params as { kind: ConfigKind };
      return z.toJSONSchema(CONFIG_SCHEMAS[kind], { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
    },
  };
}
