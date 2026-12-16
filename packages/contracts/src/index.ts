import { accountOperations } from "./operations/accounts.ts";
import { browserOperations } from "./operations/browser.ts";
import { configOperations } from "./operations/configs.ts";
import { eventOperations } from "./operations/events.ts";
import { resultOperations } from "./operations/results.ts";
import { runOperations } from "./operations/runs.ts";
import { systemOperations } from "./operations/system.ts";
import { workOperations } from "./operations/work.ts";
import type { Operation } from "./operation.ts";

export * from "./auth.ts";
export * from "./browser.ts";
export * from "./common.ts";
export * from "./configs.ts";
export * from "./events.ts";
export * from "./openapi.ts";
export * from "./operation.ts";
export * from "./runs.ts";
export * from "./run-batches.ts";
export * from "./suppliers.ts";
export * from "./system.ts";
export * from "./work.ts";
export { ADMIN_PROFILE_ACTIONS, PROFILE_ACTIONS } from "./operations/browser.ts";

/** Every API operation, in router order (accounts, runs, results, work, configs, browser, system, events). */
export const OPERATIONS: readonly Operation[] = [
  ...accountOperations,
  ...runOperations,
  ...resultOperations,
  ...workOperations,
  ...configOperations,
  ...browserOperations,
  ...systemOperations,
  ...eventOperations,
];
