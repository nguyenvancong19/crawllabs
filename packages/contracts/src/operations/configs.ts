import { z } from "zod";

import { ConfigKind } from "../common.ts";
import { ActiveConfigs, ConfigCreated, ConfigVersionBody, ConfigVersionOut, ValidateResult } from "../configs.ts";
import { operations } from "../operation.ts";
import { id, pathOf } from "./params.ts";

const kindPath = pathOf({ kind: ConfigKind });
const versionPath = pathOf({ kind: ConfigKind, version_id: id() });

/** Config bodies are accepted as JSON or YAML and validated per kind by the handler. */
const configBody = {
  required: true,
  content: { "application/json": z.record(z.string(), z.unknown()), "application/yaml": z.string() },
};

export const configOperations = operations("configs", [
  { operationId: "get_active_configs", method: "get", path: "/configs", minRole: "viewer", response: ActiveConfigs },
  {
    operationId: "list_config_versions",
    method: "get",
    path: "/configs/{kind}/versions",
    minRole: "viewer",
    params: kindPath,
    response: z.array(ConfigVersionOut),
  },
  {
    operationId: "get_config_version",
    method: "get",
    path: "/configs/{kind}/versions/{version_id}",
    minRole: "viewer",
    params: versionPath,
    query: z.object({ format: z.enum(["json", "yaml"]).default("json") }),
    response: ConfigVersionBody,
  },
  {
    operationId: "validate_config",
    method: "post",
    path: "/configs/{kind}/validate",
    minRole: "operator",
    params: kindPath,
    requestBody: configBody,
    response: ValidateResult,
  },
  {
    operationId: "create_config_version",
    method: "post",
    path: "/configs/{kind}",
    minRole: "operator",
    status: 201,
    params: kindPath,
    query: z.object({ activate: z.boolean().default(false) }),
    requestBody: configBody,
    response: ConfigCreated,
  },
  {
    operationId: "activate_config_version",
    method: "post",
    path: "/configs/{kind}/versions/{version_id}/activate",
    minRole: "operator",
    params: versionPath,
    response: ConfigVersionOut,
  },
  {
    operationId: "get_config_schema",
    method: "get",
    path: "/configs/{kind}/schema",
    minRole: "viewer",
    params: kindPath,
    response: z.record(z.string(), z.unknown()),
  },
]);
