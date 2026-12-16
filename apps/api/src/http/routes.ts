/**
 * Registers every contract operation; operations without a handler answer 501 (spec-first).
 *
 * Fails closed: a real handler on a non-public operation is refused at startup unless an
 * `authorize` hook is supplied. JSON responses are parsed with the operation's schema, so fields
 * a handler did not mean to publish (e.g. `password_hash`) never leave the server.
 */
import { API_PREFIX, type MinRole, type Operation } from "@sourcinghub/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest, onRequestAsyncHookHandler } from "fastify";

import { NotImplementedYetError } from "./errors.ts";

declare module "fastify" {
  interface FastifyContextConfig {
    operationId?: string;
    minRole?: MinRole;
  }
}

export type Handler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export type Handlers = Readonly<Partial<Record<string, Handler>>>;

export interface RouteOptions {
  /**
   * Enforces `x-min-role`; reads it from `request.routeOptions.config.minRole`. Runs on `onRequest`,
   * before validation, so anonymous callers get 401 rather than field-level 422 details.
   */
  readonly authorize?: onRequestAsyncHookHandler;
}

const notImplemented: Handler = async () => {
  throw new NotImplementedYetError();
};

/** `/runs/{run_id}` → `/runs/:run_id` */
export function fastifyPath(template: string): string {
  return template.replace(/\{([^}]+)\}/g, ":$1");
}

function respond(op: Operation): (result: unknown) => unknown {
  const isJson = op.response && (op.responseMediaType ?? "application/json") === "application/json";
  return isJson ? (result) => op.response!.parse(result) : (result) => result;
}

export function registerOperations(
  app: FastifyInstance,
  operations: readonly Operation[],
  handlers: Handlers,
  { authorize }: RouteOptions = {},
): void {
  const unknown = Object.keys(handlers).filter((id) => !operations.some((op) => op.operationId === id));
  if (unknown.length > 0) throw new Error(`Handlers for unknown operations: ${unknown.join(", ")}`);
  const unguarded = operations.filter((op) => op.minRole !== "public" && handlers[op.operationId] && !authorize);
  if (unguarded.length > 0) {
    throw new Error(`Refusing to serve non-public operations without authorize: ${unguarded.map((op) => op.operationId).join(", ")}`);
  }

  for (const op of operations) {
    const handler = handlers[op.operationId] ?? notImplemented;
    const status = op.status ?? 200;
    const serialize = respond(op);
    app.route({
      method: op.method.toUpperCase() as Uppercase<Operation["method"]>,
      url: `${API_PREFIX}${fastifyPath(op.path)}`,
      schema: {
        ...(op.params && { params: op.params }),
        ...(op.query && { querystring: op.query }),
        ...(op.headers && { headers: op.headers }),
        ...(op.body && { body: op.body }),
      },
      config: { operationId: op.operationId, minRole: op.minRole },
      ...(authorize && op.minRole !== "public" && { onRequest: authorize }),
      handler: async (request, reply) => {
        // Default to the contract's success code; a handler may still pick another one
        // (e.g. 200 for an idempotent replay of a 201). Error paths set their own code.
        reply.code(status);
        const result = await handler(request, reply);
        if (reply.sent) return reply;
        return reply.statusCode === 204 ? reply.send() : serialize(result);
      },
    });
  }
}
