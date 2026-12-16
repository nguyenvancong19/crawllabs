import { describe, expect, it } from "vitest";

import { ApiError, toApiError, unwrap } from "@/api/problem";

describe("problem details", () => {
  it("maps RFC 9457 field errors onto form field names", () => {
    const error = toApiError(
      {
        type: "about:blank", title: "Unprocessable Entity", status: 422, detail: "Dữ liệu không hợp lệ.",
        errors: [{ path: "body.brand_keys", message: "List should have at least 1 item" }],
      },
      422,
    );

    expect(error.fieldErrors).toEqual({ brand_keys: "List should have at least 1 item" });
    expect(error.message).toBe("Dữ liệu không hợp lệ.");
  });

  it("keeps the machine code and extra members", () => {
    const error = toApiError(
      { title: "Conflict", status: 409, detail: "Đã có người nhận.", code: "ALREADY_CLAIMED", claimed_by_name: "An" },
      409,
    );

    expect(error.code).toBe("ALREADY_CLAIMED");
    expect(error.extra).toEqual({ claimed_by_name: "An" });
  });

  it("falls back to a Vietnamese message for non-problem bodies", () => {
    expect(toApiError("<html>", 403).message).toBe("Bạn không có quyền thực hiện thao tác này.");
  });

  it("unwrap throws ApiError on error results", () => {
    const response = new Response(null, { status: 501 });
    expect(() => unwrap({ error: { title: "x", status: 501 }, response })).toThrow(ApiError);
  });
});
