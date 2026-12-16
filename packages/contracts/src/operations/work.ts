import { z } from "zod";

import { HumanTaskKind, HumanTaskStatus } from "../common.ts";
import { operations } from "../operation.ts";
import { RegistryEntryOut } from "../suppliers.ts";
import {
  HumanTaskClaim,
  HumanTaskItem,
  ManualLeadCreate,
  ManualLeadOut,
  ReferenceItemPage,
  ReferenceListForm,
  ReferenceListOut,
  ReferenceListUploadResult,
  RegistryEntryCreate,
  ResolveRequest,
  UploadForm,
  UploadOut,
} from "../work.ts";
import { cursor, id, idempotencyKey, limit, pathOf } from "./params.ts";

const taskPath = pathOf({ task_id: id() });
const listPath = pathOf({ list_id: id() });
const multipart = (form: z.ZodType) => ({ required: true, content: { "multipart/form-data": form } });

export const workOperations = operations("work", [
  {
    operationId: "list_human_tasks",
    method: "get",
    path: "/human-tasks",
    minRole: "operator",
    query: z.object({
      status: HumanTaskStatus.optional(),
      kind: HumanTaskKind.optional(),
      run_id: z.int().optional(),
      browser_profile_id: z.int().optional(),
    }),
    response: z.array(HumanTaskItem),
  },
  {
    operationId: "get_human_task",
    method: "get",
    path: "/human-tasks/{task_id}",
    minRole: "operator",
    params: taskPath,
    response: HumanTaskItem,
  },
  {
    operationId: "claim_human_task",
    method: "post",
    path: "/human-tasks/{task_id}/claim",
    minRole: "operator",
    params: taskPath,
    response: HumanTaskClaim,
    responseNotes: { 409: "`ALREADY_CLAIMED` kèm `claimed_by_name`" },
  },
  {
    operationId: "release_human_task",
    method: "post",
    path: "/human-tasks/{task_id}/release",
    minRole: "operator",
    params: taskPath,
    response: HumanTaskItem,
  },
  {
    operationId: "resolve_human_task",
    method: "post",
    path: "/human-tasks/{task_id}/resolve",
    minRole: "operator",
    params: taskPath,
    body: ResolveRequest,
    response: HumanTaskItem,
    responseNotes: {
      409: "`STILL_ON_LOGIN_PAGE` | `CAPTCHA_DETECTED` | `SESSION_NOT_CONFIRMED`, kèm `action: keep_open`",
    },
  },
  {
    operationId: "create_manual_lead",
    method: "post",
    path: "/manual-leads",
    minRole: "operator",
    status: 201,
    headers: idempotencyKey,
    body: ManualLeadCreate,
    response: ManualLeadOut,
  },
  {
    operationId: "list_manual_leads",
    method: "get",
    path: "/manual-leads",
    minRole: "viewer",
    query: z.object({ run_id: z.int() }),
    response: z.array(ManualLeadOut),
  },
  {
    operationId: "create_registry_entry",
    method: "post",
    path: "/registry-entries",
    minRole: "operator",
    status: 201,
    headers: idempotencyKey,
    body: RegistryEntryCreate,
    response: RegistryEntryOut,
  },
  {
    operationId: "upload_file",
    method: "post",
    path: "/uploads",
    minRole: "operator",
    status: 201,
    requestBody: multipart(UploadForm),
    response: UploadOut,
  },
  {
    operationId: "upload_reference_list",
    method: "post",
    path: "/reference-lists",
    minRole: "operator",
    status: 201,
    requestBody: multipart(ReferenceListForm),
    response: ReferenceListUploadResult,
  },
  {
    operationId: "list_reference_lists",
    method: "get",
    path: "/reference-lists",
    minRole: "operator",
    response: z.array(ReferenceListOut),
  },
  {
    operationId: "list_reference_items",
    method: "get",
    path: "/reference-lists/{list_id}/items",
    minRole: "operator",
    params: listPath,
    query: z.object({ cursor: cursor(), limit: limit(100, 500) }),
    response: ReferenceItemPage,
  },
  {
    operationId: "activate_reference_list",
    method: "post",
    path: "/reference-lists/{list_id}/activate",
    minRole: "admin",
    params: listPath,
    response: ReferenceListOut,
  },
]);
