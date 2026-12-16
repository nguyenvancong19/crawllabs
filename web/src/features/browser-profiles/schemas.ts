import { z } from "zod";

import type { BrowserProfileCreate, ProfileLimits } from "@/api/types";

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const int = (min: number, max: number, what: string) =>
  z.number({ error: `Nhập ${what}.` }).int(`${what} phải là số nguyên.`).min(min, `Tối thiểu ${min}.`).max(max, `Tối đa ${max}.`);

/** Limits as a flat form (delay pair split, active hours behind a switch). */
export const limitsFormSchema = z
  .object({
    pages_per_hour: int(1, 600, "số trang mỗi giờ"),
    delay_min: z.number({ error: "Nhập số giây." }).min(0, "Không âm.").max(600, "Tối đa 600 giây."),
    delay_max: z.number({ error: "Nhập số giây." }).min(0, "Không âm.").max(600, "Tối đa 600 giây."),
    max_shops_per_query: int(1, 200, "số shop"),
    active_hours_on: z.boolean(),
    active_start: z.string(),
    active_end: z.string(),
    active_tz: z.string().trim().max(64),
  })
  .superRefine((v, ctx) => {
    if (v.delay_max < v.delay_min) ctx.addIssue({ code: "custom", path: ["delay_max"], message: "Phải ≥ độ trễ tối thiểu." });
    if (!v.active_hours_on) return;
    if (!TIME.test(v.active_start)) ctx.addIssue({ code: "custom", path: ["active_start"], message: "Dạng HH:MM, ví dụ 08:30." });
    if (!TIME.test(v.active_end)) ctx.addIssue({ code: "custom", path: ["active_end"], message: "Dạng HH:MM, ví dụ 22:00." });
    if (!v.active_tz) ctx.addIssue({ code: "custom", path: ["active_tz"], message: "Nhập múi giờ." });
  });
export type LimitsFormValues = z.infer<typeof limitsFormSchema>;

export const DEFAULT_TZ = "Asia/Shanghai";

export const DEFAULT_LIMITS: LimitsFormValues = {
  pages_per_hour: 120, delay_min: 8, delay_max: 25, max_shops_per_query: 20,
  active_hours_on: false, active_start: "08:00", active_end: "22:00", active_tz: DEFAULT_TZ,
};

/** Limits as openapi-fetch returns them (tuples widened to arrays). */
export type WireLimits = Omit<ProfileLimits, "delay_s"> & { delay_s: readonly number[] };

/** Rebuild the [min, max] delay tuple from the wire array, falling back to the API defaults. */
export function normalizeLimits(limits: WireLimits): ProfileLimits {
  const [min = DEFAULT_LIMITS.delay_min, max = DEFAULT_LIMITS.delay_max] = limits.delay_s;
  return { ...limits, delay_s: [min, max] };
}

export function limitsToForm(limits: ProfileLimits): LimitsFormValues {
  const hours = limits.active_hours;
  return {
    pages_per_hour: limits.pages_per_hour,
    delay_min: limits.delay_s[0],
    delay_max: limits.delay_s[1],
    max_shops_per_query: limits.max_shops_per_query,
    active_hours_on: hours !== null,
    active_start: hours?.start.slice(0, 5) ?? DEFAULT_LIMITS.active_start,
    active_end: hours?.end.slice(0, 5) ?? DEFAULT_LIMITS.active_end,
    active_tz: hours?.tz ?? DEFAULT_TZ,
  };
}

export function formToLimits(v: LimitsFormValues): ProfileLimits {
  return {
    pages_per_hour: v.pages_per_hour,
    delay_s: [v.delay_min, v.delay_max],
    max_shops_per_query: v.max_shops_per_query,
    active_hours: v.active_hours_on ? { start: v.active_start, end: v.active_end, tz: v.active_tz.trim() } : null,
  };
}

/** Looks like a password or secret was typed into the display label. Labels are shown to everyone. */
const SECRET_HINT = /(pass(word)?|mật\s*khẩu|mat\s*khau|pwd)\s*[:=]/i;

export const createProfileSchema = z.object({
  label: z.string().trim().min(1, "Nhập tên profile.").max(100, "Tối đa 100 ký tự."),
  account_label: z.string().trim().min(1, "Nhập nhãn tài khoản.").max(100, "Tối đa 100 ký tự.")
    .refine((v) => !SECRET_HINT.test(v), "Chỉ nhập nhãn để nhận biết, không nhập mật khẩu."),
  host_id: z.string().min(1, "Chọn máy chủ trình duyệt."),
  locale: z.string().trim().min(2, "Nhập ngôn ngữ, ví dụ zh-CN.").max(20),
  timezone: z.string().trim().min(1, "Nhập múi giờ.").max(64),
  limits: limitsFormSchema,
});
export type CreateProfileValues = z.infer<typeof createProfileSchema>;

export function toCreateBody(v: CreateProfileValues): BrowserProfileCreate {
  return {
    site: "alibaba1688",
    label: v.label,
    account_label: v.account_label,
    host_id: v.host_id,
    locale: v.locale,
    timezone: v.timezone,
    limits: formToLimits(v.limits),
  };
}

/** Detail-sheet form: only the limits, nested like in the create form so LimitsFields fits both. */
export const editLimitsSchema = z.object({ limits: limitsFormSchema });
export type EditLimitsValues = z.infer<typeof editLimitsSchema>;
