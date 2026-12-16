import { z } from "zod";

import { ConfigKind, datetime, model, ProblemFieldError } from "./common.ts";

export const JsonPatchOp = model(
  "JsonPatchOp",
  z.object({
    op: z.enum(["add", "remove", "replace", "move", "copy", "test"]),
    path: z.string(),
    value: z.unknown().optional(),
    from: z.string().optional(),
  }),
);

const configVersionShape = {
  id: z.int(),
  kind: ConfigKind,
  schema_ver: z.string(),
  sha256: z.string(),
  is_active: z.boolean(),
  note: z.string().nullable(),
  created_by: z.string().nullable(),
  created_at: datetime(),
};

export const ConfigVersionOut = model("ConfigVersionOut", z.object(configVersionShape));

export const ConfigVersionBody = model(
  "ConfigVersionBody",
  z.object({ ...configVersionShape, body: z.record(z.string(), z.unknown()) }),
);

export const ValidateResult = model(
  "ValidateResult",
  z.object({
    valid: z.boolean(),
    errors: z.array(ProblemFieldError).nullable().optional(),
    diff: z.array(JsonPatchOp).nullable().optional(),
  }),
);

export const ConfigCreated = model(
  "ConfigCreated",
  z.object({ id: z.int(), sha256: z.string(), is_active: z.boolean(), diff: z.array(JsonPatchOp).nullable() }),
);

export const ActiveConfigs = z.partialRecord(ConfigKind, ConfigVersionOut);
