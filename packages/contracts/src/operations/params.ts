/** Reusable parameter fragments. Query values arrive as strings; the API coerces them by schema type. */
import { z } from "zod";

export const id = () => z.int().min(1);
export const cursor = () => z.string().optional().describe("Con trỏ phân trang (opaque)");
export const limit = (fallback: number, max: number) => z.int().min(1).max(max).default(fallback);
export const idempotencyKey = z.object({ "idempotency-key": z.string().max(100).optional() });
export const snapshotRef = () =>
  z
    .string()
    .regex(/^(latest|\d+)$/)
    .default("latest")
    .describe("`latest` hoặc số seq");

export const pathOf = <T extends Record<string, z.ZodType>>(shape: T) => z.object(shape);
