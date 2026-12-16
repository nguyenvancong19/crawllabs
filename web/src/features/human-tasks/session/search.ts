import { z } from "zod";

/** Where the operator came from, so "Đã xong" / "Trả lại việc" return there. */
export const vncSessionSearchSchema = z.object({
  from: z.enum(["profiles", "tasks"]).optional().catch(undefined),
});

export type VncSessionSearch = z.infer<typeof vncSessionSearchSchema>;
