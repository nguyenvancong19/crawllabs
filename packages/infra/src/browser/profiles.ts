/**
 * Profile operations shared by the API (buttons) and the worker (periodic checks): start/stop a
 * profile's browser on its host, check whether the site session is still logged in, and open the
 * human task that hands the browser to a person when it is not (SAD 04 §4.6, plan v2 Bước 9).
 */
import type { Alibaba1688Config } from "@sourcinghub/core";
import {
  getProfile,
  openProfileTask,
  recordSessionCheck,
  setProfileRunning,
  setProfileStatus,
  type Db,
  type ProfileRecord,
  type ProfileStatus,
  type TaskRecord,
} from "@sourcinghub/db";

import type { SecretStore } from "../crypto/secret-box.ts";
import { HostError, hostClient } from "./host-client.ts";

export interface ProfileServiceDeps {
  readonly db: Db;
  readonly secrets: SecretStore;
}

export interface SessionOutcome {
  readonly loggedIn: boolean;
  readonly captcha: boolean;
  readonly note: string;
  readonly status: ProfileStatus | null;
  /** `opened`: this check created the task (people are notified once, not on every check). */
  readonly task: (TaskRecord & { readonly opened: boolean }) | null;
}

async function profileOrThrow(db: Db, id: number): Promise<ProfileRecord> {
  const profile = await getProfile(db, id);
  if (!profile) throw new HostError(404, `Không có profile #${id}`);
  if (profile.displayNo === null) throw new HostError(409, `Profile #${id} chưa được cấp màn hình`);
  return profile;
}

/** Starts the profile's browser (idempotent). A new profile leaves `draft` for `needs_login`. */
export async function startProfile(deps: ProfileServiceDeps, id: number, startUrl: string | null = null): Promise<ProfileRecord> {
  const profile = await profileOrThrow(deps.db, id);
  if (profile.status === "disabled") throw new HostError(409, "Profile đang tắt; bật lại trước khi khởi động.");
  const client = await hostClient(deps.db, deps.secrets, profile.hostId);
  try {
    await client.start(id, { display_no: profile.displayNo!, locale: profile.locale, timezone: profile.timezone, window_size: profile.windowSize, start_url: startUrl });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await setProfileRunning(deps.db, id, false, message.slice(0, 500));
    await setProfileStatus(deps.db, id, "error", { from: ["draft", "needs_login", "ready"], lastError: message.slice(0, 500) });
    throw error;
  }
  await setProfileRunning(deps.db, id, true, null);
  await setProfileStatus(deps.db, id, "needs_login", { from: ["draft", "error"] });
  return (await getProfile(deps.db, id))!;
}

export async function stopProfile(deps: ProfileServiceDeps, id: number): Promise<void> {
  const profile = await profileOrThrow(deps.db, id);
  if (profile.status === "busy") throw new HostError(409, "Profile đang được một lần chạy dùng; đợi xong hoặc hủy lần chạy đó.");
  const client = await hostClient(deps.db, deps.secrets, profile.hostId);
  await client.stop(id);
  await setProfileRunning(deps.db, id, false);
}

function taskDeadline(cfg: Alibaba1688Config): Date {
  return new Date(Date.now() + cfg.human_task_timeout_h * 3_600_000);
}

/**
 * Checks the site session in the running browser (starting it when needed). Logged out or a
 * CAPTCHA → the profile waits for a person and its human task is opened (the login page is put in
 * front of the person for a login).
 */
export async function checkProfileSession(
  deps: ProfileServiceDeps,
  id: number,
  cfg: Alibaba1688Config,
  /** `showLoginPage: false` when a person is already working in the window (do not navigate away). */
  options: { startIfStopped?: boolean; showLoginPage?: boolean } = {},
): Promise<SessionOutcome> {
  let profile = await profileOrThrow(deps.db, id);
  // The agent's start is idempotent and the DB flag may lag a host restart: ask the agent itself.
  if (options.startIfStopped) profile = await startProfile(deps, id);
  else if (!profile.running) throw new HostError(409, "Profile chưa chạy.");
  const client = await hostClient(deps.db, deps.secrets, profile.hostId);
  const result = await client.checkSession(id, {
    url: cfg.session_check_url,
    login_url_patterns: cfg.detect.login_url_patterns,
    captcha_url_patterns: cfg.detect.captcha_url_patterns,
    captcha_selectors: cfg.detect.captcha_selectors,
  });
  const status = await recordSessionCheck(deps.db, id, result.logged_in, result.note);
  let task: SessionOutcome["task"] = null;
  if (!result.logged_in) {
    task = await openProfileTask(deps.db, {
      profileId: id,
      kind: result.captcha ? "captcha" : "login_1688",
      reason: result.note,
      expiresAt: taskDeadline(cfg),
    });
    if (!result.captcha && options.showLoginPage !== false) await client.open(id, cfg.login_url).catch(() => undefined);
  }
  return { loggedIn: result.logged_in, captcha: result.captcha, note: result.note, status, task };
}

/**
 * Hands the profile to a person: browser running, the profile's open task (a login task when there
 * is none) and, unless the session is fine, the login page in front.
 */
export async function openLoginSession(deps: ProfileServiceDeps, id: number, cfg: Alibaba1688Config): Promise<TaskRecord> {
  // Idempotent on the agent: also recovers a browser lost to a host restart.
  const profile = await startProfile(deps, id, cfg.login_url);
  const task = await openProfileTask(deps.db, { profileId: id, kind: "login_1688", reason: "Đăng nhập tài khoản 1688 cho profile", expiresAt: taskDeadline(cfg) });
  if (profile.status !== "ready") {
    const client = await hostClient(deps.db, deps.secrets, profile.hostId);
    await client.open(id, cfg.login_url).catch(() => undefined);
  }
  return task;
}
