import { describe, expect, it } from "vitest";

import { prettyPointer, previewValue, toDiffRows } from "../diff-format";

describe("prettyPointer", () => {
  it("unescapes RFC 6901 tokens and joins with ›", () => {
    expect(prettyPointer("/weights/brand_match")).toBe("weights › brand_match");
    expect(prettyPointer("/a~1b/c~0d")).toBe("a/b › c~d");
    expect(prettyPointer("")).toBe("(toàn bộ)");
  });
});

describe("toDiffRows", () => {
  it("labels ops in Vietnamese and hides values of removals", () => {
    const rows = toDiffRows([
      { op: "replace", path: "/shortlist_size", value: 30 },
      { op: "remove", path: "/old" },
      { op: "add", path: "/templates/3", value: "兰蔻 货源" },
      { op: "move", from: "/a", path: "/b" },
    ]);
    expect(rows.map((r) => [r.label, r.path, r.value])).toEqual([
      ["Sửa", "shortlist_size", "30"],
      ["Xóa", "old", null],
      ["Thêm", "templates › 3", "兰蔻 货源"],
      ["Chuyển", "a → b", null],
    ]);
  });

  it("returns no rows for an empty or missing diff", () => {
    expect(toDiffRows(null)).toEqual([]);
  });

  it("truncates long values", () => {
    expect(previewValue("x".repeat(500))!.length).toBe(160);
  });
});
