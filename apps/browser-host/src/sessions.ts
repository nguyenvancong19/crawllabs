/**
 * One running browser per profile: Xvfb display → Chromium (persistent user-data-dir, CDP on
 * loopback) → x11vnc on loopback. Patterns from snailprofile's SessionManager: single-flight start,
 * wait for CDP, mark a clean exit so Chromium does not offer to "restore" after a crash, and stop
 * the browser before its display.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { AgentSettings } from "./settings.ts";

export interface StartSpec {
  readonly displayNo: number;
  readonly locale: string;
  readonly timezone: string;
  readonly windowSize: string;
  readonly startUrl?: string | null;
}

export interface Session {
  readonly profileId: number;
  readonly displayNo: number;
  readonly cdpPort: number;
  readonly vncPort: number;
  readonly startedAt: Date;
  /** Named, so stopping can follow the right order (browser → VNC → display). */
  readonly processes: { readonly xvfb: ChildProcess; readonly chromium: ChildProcess; readonly vnc: ChildProcess };
  browserWsUrl: string;
}

/** Spawns a process; tests replace it. */
export type Spawner = (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => ChildProcess;

export const defaultSpawner: Spawner = (command, args, env) => spawn(command, [...args], { env, stdio: ["ignore", "ignore", "pipe"], detached: false });

const TAIL_LINES = 6;

/** Keeps the last stderr lines of a child (always drained, so a full pipe never blocks it). */
function stderrTail(child: ChildProcess): () => string {
  const lines: string[] = [];
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    lines.push(...chunk.split("\n").filter(Boolean));
    lines.splice(0, Math.max(0, lines.length - TAIL_LINES));
  });
  return () => lines.join(" | ").slice(0, 600);
}

export class AgentError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const READY_TIMEOUT_MS = 20_000;
const STOP_GRACE_MS = 8_000;

/** Chromium records a crash in Preferences; reset it so the next start shows no "restore" bubble. */
export function markCleanExit(userDataDir: string): boolean {
  const file = join(userDataDir, "Default", "Preferences");
  if (!existsSync(file)) return false;
  try {
    const prefs = JSON.parse(readFileSync(file, "utf8")) as { profile?: { exit_type?: string; exited_cleanly?: boolean } };
    prefs.profile ??= {};
    if (prefs.profile.exit_type === "Normal" && prefs.profile.exited_cleanly === true) return false;
    prefs.profile.exit_type = "Normal";
    prefs.profile.exited_cleanly = true;
    writeFileSync(file, JSON.stringify(prefs));
    return true;
  } catch {
    return false; // half-written file: let Chromium deal with it
  }
}

async function waitFor<T>(what: string, probe: () => Promise<T | null>, timeoutMs = READY_TIMEOUT_MS): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await probe().catch(() => null);
    if (value !== null) return value;
    await sleep(200);
  }
  throw new AgentError(500, `${what} không sẵn sàng sau ${timeoutMs / 1000}s`);
}

const tcpOpen = (port: number) =>
  new Promise<true | null>((resolve) => {
    const socket = connect({ host: "127.0.0.1", port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(null));
  });

async function cdpBrowserUrl(port: number): Promise<string | null> {
  const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1_000) });
  if (!response.ok) return null;
  return ((await response.json()) as { webSocketDebuggerUrl?: string }).webSocketDebuggerUrl ?? null;
}

function parseWindow(size: string): [number, number] {
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(size);
  return match ? [Number(match[1]), Number(match[2])] : [1280, 800];
}

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

async function terminate(child: ChildProcess): Promise<void> {
  if (exited(child)) return;
  child.kill("SIGTERM");
  const end = Date.now() + STOP_GRACE_MS;
  while (!exited(child) && Date.now() < end) await sleep(100);
  if (!exited(child)) child.kill("SIGKILL");
}

export class SessionManager {
  private readonly sessions = new Map<number, Session>();
  private readonly starting = new Map<number, Promise<Session>>();
  /** A profile being stopped: a new start waits until its old processes are gone (ports, display). */
  private readonly stopping = new Map<number, Promise<boolean>>();

  constructor(
    private readonly settings: AgentSettings,
    private readonly spawner: Spawner = defaultSpawner,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  list(): Session[] {
    return [...this.sessions.values()];
  }

  get(profileId: number): Session | undefined {
    const session = this.sessions.get(profileId);
    // A browser closed from inside the VNC window (or crashed) is no longer a session.
    if (session && Object.values(session.processes).some(exited)) {
      void this.stop(profileId);
      return undefined;
    }
    return session;
  }

  userDataDir(profileId: number): string {
    return join(this.settings.PROFILES_DIR, String(profileId));
  }

  /** Idempotent: an already running (or starting) profile returns its session. */
  start(profileId: number, spec: StartSpec): Promise<Session> {
    const running = this.get(profileId);
    if (running) return Promise.resolve(running);
    const pending = this.starting.get(profileId);
    if (pending) return pending;
    const stopping = this.stopping.get(profileId);
    if (stopping) return stopping.then(() => this.start(profileId, spec));
    if (this.sessions.size + this.starting.size >= this.settings.CAPACITY) {
      return Promise.reject(new AgentError(409, `Máy chủ đã chạy đủ ${this.settings.CAPACITY} trình duyệt`));
    }
    const started = this.doStart(profileId, spec).finally(() => this.starting.delete(profileId));
    this.starting.set(profileId, started);
    return started;
  }

  private async doStart(profileId: number, spec: StartSpec): Promise<Session> {
    for (const binary of [this.settings.CHROMIUM_PATH, this.settings.XVFB_PATH, this.settings.X11VNC_PATH]) {
      if (!existsSync(binary)) throw new AgentError(500, `Thiếu chương trình ${binary} trong máy chủ trình duyệt`);
    }
    const display = this.settings.DISPLAY_BASE + spec.displayNo;
    const cdpPort = this.settings.CDP_PORT_BASE + spec.displayNo;
    const vncPort = this.settings.VNC_PORT_BASE + spec.displayNo;
    const [width, height] = parseWindow(spec.windowSize);
    const userDataDir = this.userDataDir(profileId);
    mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
    markCleanExit(userDataDir);

    const processes: ChildProcess[] = []; // spawned so far, for cleanup on failure
    // Only what the programs need: the agent's own environment (host token…) never reaches a browser.
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: process.env.HOME ?? "/home/browser",
      DISPLAY: `:${display}`,
      TZ: spec.timezone,
      LANG: `${spec.locale.replace("-", "_")}.UTF-8`,
    };
    try {
      const xvfb = this.spawner(this.settings.XVFB_PATH, [`:${display}`, "-screen", "0", `${width}x${height}x24`, "-nolisten", "tcp"], env);
      processes.push(xvfb);
      stderrTail(xvfb);
      await waitFor("Màn hình ảo", async () => (existsSync(`/tmp/.X11-unix/X${display}`) ? true : null));

      const args = [
        `--user-data-dir=${userDataDir}`,
        "--remote-debugging-address=127.0.0.1",
        `--remote-debugging-port=${cdpPort}`,
        `--lang=${spec.locale}`,
        `--window-size=${width},${height}`,
        "--window-position=0,0",
        "--no-first-run",
        "--no-default-browser-check",
        "--password-store=basic",
        "--disable-dev-shm-usage",
        ...(this.settings.CHROMIUM_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
        spec.startUrl ?? "about:blank",
      ];
      const chromium = this.spawner(this.settings.CHROMIUM_PATH, args, env);
      processes.push(chromium);
      const chromiumErrors = stderrTail(chromium);
      const browserWsUrl = await waitFor("Chromium (CDP)", () => cdpBrowserUrl(cdpPort)).catch((error: Error) => {
        throw new AgentError(500, `${error.message}${chromiumErrors() ? ` — ${chromiumErrors()}` : ""}`);
      });

      const vnc = this.spawner(this.settings.X11VNC_PATH, ["-display", `:${display}`, "-rfbport", String(vncPort), "-localhost", "-forever", "-shared", "-nopw", "-quiet", "-noxdamage"], env);
      processes.push(vnc);
      stderrTail(vnc);
      await waitFor("VNC", () => tcpOpen(vncPort));

      const session: Session = { profileId, displayNo: spec.displayNo, cdpPort, vncPort, startedAt: new Date(), processes: { xvfb, chromium, vnc }, browserWsUrl };
      this.sessions.set(profileId, session);
      this.log(`profile ${profileId}: started on :${display}`);
      return session;
    } catch (error) {
      for (const child of processes.reverse()) await terminate(child);
      throw error;
    }
  }

  /** Closes the browser gracefully (cookies flushed), then VNC and the display. */
  stop(profileId: number): Promise<boolean> {
    const inFlight = this.stopping.get(profileId);
    if (inFlight) return inFlight;
    const session = this.sessions.get(profileId);
    if (!session) return Promise.resolve(false);
    this.sessions.delete(profileId);
    const done = this.doStop(session).finally(() => this.stopping.delete(profileId));
    this.stopping.set(profileId, done);
    return done;
  }

  private async doStop(session: Session): Promise<boolean> {
    const { xvfb, chromium, vnc } = session.processes;
    await closeBrowser(session.browserWsUrl).catch(() => undefined);
    for (const child of [chromium, vnc, xvfb]) await terminate(child);
    markCleanExit(this.userDataDir(session.profileId));
    this.log(`profile ${session.profileId}: stopped`);
    return true;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.stop(id)));
    await Promise.all(this.stopping.values());
  }
}

/** `Browser.close` over CDP lets Chromium write cookies and its exit state, unlike a signal. */
async function closeBrowser(wsUrl: string): Promise<void> {
  const { WebSocket } = await import("ws");
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error("Browser.close timeout"));
    }, 5_000);
    socket.on("open", () => socket.send(JSON.stringify({ id: 1, method: "Browser.close" })));
    socket.on("close", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  await sleep(1_500);
}
