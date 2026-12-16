import { registerEmailRoutes } from "./auth/email-verification.ts";
import multipart from "@fastify/multipart";
import { OPERATIONS } from "@sourcinghub/contracts";
import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";

import { checkRunResource } from "./auth/run-access.ts";
import { authorizer } from "./auth/authorize.ts";
import type { AppContext } from "./context.ts";
import { accountHandlers } from "./handlers/accounts.ts";
import { browserHandlers } from "./handlers/browser.ts";
import { configHandlers } from "./handlers/configs.ts";
import { eventHandlers } from "./handlers/events.ts";
import { evidenceHandlers } from "./handlers/evidence.ts";
import { humanTaskHandlers } from "./handlers/human-tasks.ts";
import { proxyHandlers } from "./handlers/proxies.ts";
import { referenceListHandlers } from "./handlers/reference-lists.ts";
import { resultHandlers } from "./handlers/results.ts";
import { excelBatchHandlers } from "./handlers/excel-batches.ts";
import { runHandlers } from "./handlers/runs.ts";
import { healthHandlers, systemHandlers } from "./handlers/system.ts";
import { errorHandler, notFoundHandler, sendProblem } from "./http/errors.ts";
import { registerOperations, type Handlers } from "./http/routes.ts";
import { zodValidatorCompiler } from "./http/validation.ts";
import { attachVncGateway } from "./vnc.ts";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const YAML_TYPES = ["application/yaml", "application/x-yaml", "text/yaml"];

export interface BuildOptions {
  readonly fastify?: FastifyServerOptions;
  /** Without a context only public operations answer (contract tests); the rest are 501. */
  readonly context?: AppContext;
}

function allHandlers(ctx: AppContext): Handlers {
  return {
    ...healthHandlers,
    ...accountHandlers(ctx),
    ...runHandlers(ctx),
    ...excelBatchHandlers(ctx),
    ...referenceListHandlers(ctx),
    ...proxyHandlers(ctx),
    ...resultHandlers(ctx),
    ...evidenceHandlers(ctx),
    ...configHandlers(ctx),
    ...systemHandlers(ctx),
    ...eventHandlers(ctx),
    ...browserHandlers(ctx),
    ...humanTaskHandlers(ctx),
  };
}

export async function buildApp(options: BuildOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    ...options.fastify,
    // Router-level failures (malformed URL, bad content type) also answer problem+json.
    frameworkErrors: (error, request, reply) => sendProblem(request, reply, error.statusCode ?? 400, error.message),
  });
  app.setValidatorCompiler(zodValidatorCompiler);
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);
  // Config versions may be posted as YAML; the handler parses and validates them per kind.
  app.addContentTypeParser(YAML_TYPES, { parseAs: "string" }, (_request, body, done) => done(null, body));
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
  const ctx = options.context;
  if (ctx) {
    registerEmailRoutes(app, ctx);
    app.addHook("preHandler", async (request) => checkRunResource(ctx, request));
    registerOperations(app, OPERATIONS, allHandlers(ctx), { authorize: authorizer(ctx) });
    attachVncGateway(app, ctx);
  } else {
    registerOperations(app, OPERATIONS, healthHandlers);
  }
  return app;
}
