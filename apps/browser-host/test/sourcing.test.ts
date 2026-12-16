import { expect, test } from "vitest";
import { allowed1688Url } from "../src/alibaba1688.ts";

test("allowed1688Url uses the expected marketplace domain", () => {
  expect(allowed1688Url("https://s.1688.com/")).toBe(true);
  expect(allowed1688Url("https://1688.com.example.org/")).toBe(false);
});
