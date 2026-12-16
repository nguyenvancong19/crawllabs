/** RFC 9457 problem details for every error path (SAD 08 §8.2). */
import { STATUS_CODES } from "node:http";

import type { ProblemFieldError } from "@sourcinghub/contracts";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";

import type { FieldIssue } from "./validation.ts";

export const PROBLEM_MEDIA_TYPE = "application/problem+json";

/** Domain error rendered as problem details; `extra` becomes RFC 9457 extension members. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
    readonly code?: string,
    readonly extra: Readonly<Record<string, unknown>> = {},
  ) {
    super(detail);
    this.name = "ApiError";
  }
}

export class NotImplementedYetError extends ApiError {
  constructor() {
    super(501, "Endpoint đã có trong hợp đồng API nhưng chưa triển khai.");
  }
}

/** Fastify validation contexts → the location prefixes used in `errors[].path`. */
const LOCATION: Readonly<Record<string, string>> = { body: "body", querystring: "query", params: "path", headers: "header" };

export function sendProblem(
  request: FastifyRequest,
  reply: FastifyReply,
  status: number,
  detail?: string,
  fields: Record<string, unknown> = {},
): FastifyReply {
  const body = {
    type: "about:blank",
    title: STATUS_CODES[status] ?? "Error",
    status,
    ...(detail && { detail }),
    instance: request.url.split("?", 1)[0],
    ...fields,
  };
  return reply.code(status).type(PROBLEM_MEDIA_TYPE).send(body);
}

function fieldErrors(error: FastifyError): ProblemFieldError[] {
  const location = LOCATION[error.validationContext ?? "body"] ?? "body";
  return (error.validation as unknown as FieldIssue[]).map((issue) => ({
    path: [location, ...issue.params.path].join("."),
    message: issue.message,
  }));
}

export function errorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  if (error.validation) {
    return sendProblem(request, reply, 422, "Dữ liệu không hợp lệ.", { errors: fieldErrors(error) });
  }
  if (error instanceof ApiError) {
    return sendProblem(request, reply, error.status, error.detail, { ...(error.code && { code: error.code }), ...error.extra });
  }
  const status = error.statusCode ?? 500;
  if (status >= 400 && status < 500) return sendProblem(request, reply, status, error.message);
  request.log.error({ err: error }, "Unhandled error");
  return sendProblem(request, reply, 500, "Lỗi máy chủ, vui lòng thử lại sau.");
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return sendProblem(request, reply, 404, "Không tìm thấy đường dẫn.");
}
