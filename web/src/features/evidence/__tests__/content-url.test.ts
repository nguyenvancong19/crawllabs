import { describe, expect, it } from "vitest";

import { resolveContentUrl } from "../content-url";

const BASE = "https://app.example.com";

describe("resolveContentUrl", () => {
  it("keeps absolute presigned http(s) URLs and resolves relative ones", () => {
    expect(resolveContentUrl("https://s3.example.com/a.png?X-Amz-Signature=1", "shot", BASE)).toBe("https://s3.example.com/a.png?X-Amz-Signature=1");
    expect(resolveContentUrl("/files/1.txt?token=abc", "text", BASE)).toBe("https://app.example.com/files/1.txt?token=abc");
  });

  it("rejects javascript: and mismatched data: URLs", () => {
    expect(resolveContentUrl("javascript:alert(1)", "html", BASE)).toBeNull();
    expect(resolveContentUrl("data:text/html,<script>", "shot", BASE)).toBeNull();
    expect(resolveContentUrl("data:text/plain,hi", "text", BASE)).toBeNull();
  });

  it("allows data: URLs matching the element type", () => {
    expect(resolveContentUrl("data:image/svg+xml,<svg/>", "shot", BASE)).toBe("data:image/svg+xml,<svg/>");
    expect(resolveContentUrl("data:text/html,<p>x</p>", "html", BASE)).toBe("data:text/html,<p>x</p>");
  });
});
