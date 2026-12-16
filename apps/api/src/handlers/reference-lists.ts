/**
 * The customer's lists of known suppliers (UC08, PL03 #3): upload CSV/XLSX, browse, activate. New
 * runs pin the active list; a supplier is "new" when it matches nothing on that list.
 */
import type { ReferenceItemOut, ReferenceListOut, ReferenceListUploadResult } from "@sourcinghub/contracts";
import { activateReferenceList, createReferenceList, getReferenceList, listReferenceItems, listReferenceLists, type ReferenceListRecord } from "@sourcinghub/db";
import { readReferenceInput } from "@sourcinghub/export";
import type { FastifyRequest } from "fastify";
import type { z } from "zod";

import { currentUser } from "../auth/authorize.ts";
import type { AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import type { Handlers } from "../http/routes.ts";
import { decodeCursor, encodeCursor, iso, notFound } from "./format.ts";

const ACCEPTED = /\.(csv|xlsx)$/i;
const MAX_LABEL_CHARS = 100;

function listOut(list: ReferenceListRecord): z.infer<typeof ReferenceListOut> {
  return { id: list.id, label: list.label, item_count: list.itemCount, is_active: list.isActive, created_at: iso(list.createdAt) };
}

const invalid = (message: string, path = "body.file") => new ApiError(422, message, "INVALID_INPUT", { errors: [{ path, message }] });

/** The uploaded file and its form fields (label, activate). */
async function uploadedList(request: FastifyRequest) {
  const part = await request.file();
  if (!part) throw invalid("Chọn file CSV hoặc XLSX.");
  if (!ACCEPTED.test(part.filename)) throw invalid("Chỉ nhận file .csv hoặc .xlsx.");
  const bytes = await part.toBuffer();
  const field = (name: string) => {
    const value = part.fields[name] as { value?: unknown } | undefined;
    return typeof value?.value === "string" ? value.value.trim() : "";
  };
  const label = field("label") || part.filename.replace(ACCEPTED, "");
  if (label.length > MAX_LABEL_CHARS) throw invalid(`Tên danh sách tối đa ${MAX_LABEL_CHARS} ký tự.`, "body.label");
  return { bytes, filename: part.filename, label, activate: field("activate") === "true" };
}

export function referenceListHandlers(ctx: AppContext): Handlers {
  return {
    upload_reference_list: async (request, reply): Promise<z.infer<typeof ReferenceListUploadResult>> => {
      const upload = await uploadedList(request);
      let input;
      try {
        input = await readReferenceInput(upload.bytes, upload.filename);
      } catch (error) {
        throw invalid((error as Error).message);
      }
      if (input.items.length === 0) throw invalid("File không có giá trị nào dùng được để đối chiếu.");
      const user = currentUser(request);
      const created = await ctx.db.transaction().execute(async (tx) => {
        const result = await createReferenceList(tx, { label: upload.label, createdBy: user.id, items: input.items });
        if (upload.activate) await activateReferenceList(tx, result.listId, user.id);
        return result;
      });
      reply.code(201);
      return { list_id: created.listId, item_count: created.itemCount, skipped_rows: input.skippedRows.map((r) => ({ row: r.row, reason: r.reason })) };
    },

    list_reference_lists: async (request) => (await listReferenceLists(ctx.db, currentUser(request).id)).map(listOut),

    list_reference_items: async (request) => {
      const { list_id: listId } = request.params as { list_id: number };
      const { cursor, limit } = request.query as { cursor?: string; limit: number };
      const list = (await getReferenceList(ctx.db, listId, currentUser(request).id)) ?? notFound(`danh sách #${listId}`);
      const offset = decodeCursor(cursor) ?? 0;
      const page = await listReferenceItems(ctx.db, listId, offset, limit);
      const items: z.infer<typeof ReferenceItemOut>[] = page.items.map((i) => ({ id: i.id, kind: i.kind, raw_value: i.rawValue, norm_value: i.normValue }));
      return { items, next_cursor: page.hasMore ? encodeCursor(offset + limit) : null, total: list.itemCount };
    },

    activate_reference_list: async (request) => {
      const { list_id: listId } = request.params as { list_id: number };
      if (!(await ctx.db.transaction().execute((tx) => activateReferenceList(tx, listId, currentUser(request).id)))) notFound(`danh sách #${listId}`);
      return listOut((await getReferenceList(ctx.db, listId, currentUser(request).id))!);
    },
  };
}
