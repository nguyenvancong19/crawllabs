import { expect, test } from "vitest";
import { search1688Url } from "../src/tasks/alibaba1688.ts";

test("search1688Url uses the expected marketplace domain", () => {
  const url = new URL(search1688Url("OEM", 2));
  expect(url.hostname).toBe("s.1688.com");
  expect(url.searchParams.get("beginPage")).toBe("2");
});
