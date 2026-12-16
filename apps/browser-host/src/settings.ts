/** Agent settings from the environment (deploy/browser-host, `.env.example`). */
import { z } from "zod";

const settingsSchema = z.object({
  HOST_ID: z.string().regex(/^[a-z0-9-]{1,32}$/).default("sg"),
  /** Shared with the API (stored encrypted there); every call except /healthz must carry it. */
  BROWSER_HOST_TOKEN: z.string().min(32, "BROWSER_HOST_TOKEN phải dài ≥ 32 ký tự"),
  /** Still accepted while the API switches to a new token (rotation without downtime). */
  BROWSER_HOST_TOKEN_PREVIOUS: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(32).optional()),
  PORT: z.coerce.number().int().min(1).max(65_535).default(8788),
  BIND: z.string().default("0.0.0.0"),
  PROFILES_DIR: z.string().default("/profiles"),
  CAPACITY: z.coerce.number().int().min(1).max(64).default(2),
  CHROMIUM_PATH: z.string().default("/usr/bin/chromium"),
  XVFB_PATH: z.string().default("/usr/bin/Xvfb"),
  X11VNC_PATH: z.string().default("/usr/bin/x11vnc"),
  /**
   * The container is the outer sandbox; Chromium's own sandbox stays on unless the runtime cannot
   * create user namespaces (some Docker setups). Opt-out only, never the default.
   */
  CHROMIUM_NO_SANDBOX: z.enum(["0", "1"]).default("0"),
  /** Display :N, CDP and VNC ports derive from the profile's display number. */
  DISPLAY_BASE: z.coerce.number().int().default(100),
  CDP_PORT_BASE: z.coerce.number().int().default(9300),
  VNC_PORT_BASE: z.coerce.number().int().default(6100),
  VERSION: z.string().default("0.1.0"),
});

export type AgentSettings = z.infer<typeof settingsSchema>;

export function loadAgentSettings(env: NodeJS.ProcessEnv = process.env): AgentSettings {
  const result = settingsSchema.safeParse(env);
  if (!result.success) throw new Error(`Invalid browser-host settings: ${z.prettifyError(result.error)}`);
  return result.data;
}
