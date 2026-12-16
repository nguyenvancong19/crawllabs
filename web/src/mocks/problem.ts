import { HttpResponse } from "msw";

export function problem(status: number, detail: string, errors?: Array<{ path: string; message: string }>) {
  return HttpResponse.json(
    { type: "about:blank", title: "Error", status, detail, ...(errors ? { errors } : {}) },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );
}

/** Problem with a machine code and extension members, e.g. ALREADY_CLAIMED + claimed_by_name. */
export function problemWith(status: number, code: string, detail: string, extra: Record<string, unknown> = {}) {
  return HttpResponse.json(
    { type: "about:blank", title: "Error", status, code, detail, ...extra },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );
}
