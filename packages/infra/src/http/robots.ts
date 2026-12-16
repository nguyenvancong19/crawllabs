/**
 * robots.txt per origin (sources.yaml `respect_robots`). Follows Google's handling: 4xx means no
 * rules (allow), 5xx or unreachable means "assume disallowed" for a short time, then try again.
 */
import { createRequire } from "node:module";

import { decodeBody } from "./charset.ts";
import type { Fetcher } from "./fetcher.ts";

interface RobotsRules {
  isAllowed(url: string, userAgent?: string): boolean | undefined;
  getCrawlDelay(userAgent?: string): number | undefined;
}

// robots-parser is CommonJS (`module.exports = fn`) and its typings declare an ESM default export.
const robotsParser = createRequire(import.meta.url)("robots-parser") as (url: string, contents: string) => RobotsRules;

const ROBOTS_MAX_BYTES = 512 * 1024;
const OK_TTL_MS = 24 * 3_600_000;
const FAILURE_TTL_MS = 10 * 60_000;
const MAX_ORIGINS = 2_000;

export interface RobotsDecision {
  readonly allowed: boolean;
  readonly crawlDelayS: number | null;
  /** Why a URL is disallowed: the rules said so, or robots.txt could not be read. */
  readonly reason: "rules" | "unavailable" | null;
}

interface Entry {
  readonly expiresAt: number;
  readonly check: (url: string) => RobotsDecision;
}

export class RobotsCache {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly fetcher: Fetcher,
    private readonly userAgent: string,
    private readonly now: () => number = Date.now,
  ) {}

  async decide(url: string): Promise<RobotsDecision> {
    const origin = new URL(url).origin;
    let entry = this.entries.get(origin);
    if (!entry || entry.expiresAt <= this.now()) {
      entry = await this.load(origin);
      this.entries.delete(origin);
      this.entries.set(origin, entry);
      if (this.entries.size > MAX_ORIGINS) this.entries.delete(this.entries.keys().next().value!);
    }
    return entry.check(url);
  }

  private async load(origin: string): Promise<Entry> {
    const robotsUrl = `${origin}/robots.txt`;
    try {
      const page = await this.fetcher.fetch(robotsUrl);
      if (page.status >= 400 && page.status < 500) return this.entry(OK_TTL_MS, () => ({ allowed: true, crawlDelayS: null, reason: null }));
      if (page.status >= 500 || page.body.length > ROBOTS_MAX_BYTES) return this.unavailable();
      const rules = robotsParser(robotsUrl, decodeBody(page.body, page.contentType).text);
      return this.entry(OK_TTL_MS, (target) => {
        const allowed = rules.isAllowed(target, this.userAgent) !== false;
        return { allowed, crawlDelayS: rules.getCrawlDelay(this.userAgent) ?? null, reason: allowed ? null : "rules" };
      });
    } catch {
      return this.unavailable();
    }
  }

  private unavailable(): Entry {
    return this.entry(FAILURE_TTL_MS, () => ({ allowed: false, crawlDelayS: null, reason: "unavailable" }));
  }

  private entry(ttlMs: number, check: Entry["check"]): Entry {
    return { expiresAt: this.now() + ttlMs, check };
  }
}
