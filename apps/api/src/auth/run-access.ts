/** Run data is private to its creator, including for administrators and API keys. */
import type { FastifyRequest } from "fastify";
import type { AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import { currentUser } from "./authorize.ts";

export async function requireRunAccess(ctx: AppContext, request: FastifyRequest, runId: number): Promise<void> {
  const row = await ctx.db.selectFrom("run").select("id")
    .where("id", "=", String(runId)).where("created_by", "=", String(currentUser(request).id)).executeTakeFirst();
  if (!row) throw new ApiError(404, "Không tìm thấy lần chạy.", "NOT_FOUND");
}

/** Runs after contract validation, covering every nested run route and indirect object id. */
export async function checkRunResource(ctx: AppContext, request: FastifyRequest): Promise<void> {
  if (!request.principal) return; // Evidence capability tokens have their own validation.
  const params = request.params as Record<string, number>;
  const query = request.query as Record<string, number>;
  const direct = params.run_id ?? query.run_id;
  if (direct !== undefined) await requireRunAccess(ctx, request, direct);
  const refs = [
    ["evidence_id", "evidence"], ["export_id", "export_file"], ["task_id", "human_task"],
  ] as const;
  for (const [key, table] of refs) {
    if (params[key] === undefined) continue;
    const row = await ctx.db.selectFrom(table).select("run_id").where("id", "=", String(params[key])).executeTakeFirst();
    if (!row || (row.run_id === null && currentUser(request).role !== "admin")) throw new ApiError(404, "Không tìm thấy dữ liệu.", "NOT_FOUND");
    if (row.run_id !== null && currentUser(request).role === "admin") throw new ApiError(403, "Quản trị viên chỉ xử lý phiên trình duyệt hệ thống.", "FORBIDDEN");
    if (row.run_id !== null) await requireRunAccess(ctx, request, Number(row.run_id));
  }
}
