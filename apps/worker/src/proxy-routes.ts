/**
 * Crawling through an approved proxy (HĐ 6.4), by label: a fetcher and robots.txt cache that use it.
 * A proxy that is unknown, disabled or unapproved gives null, so the fetch stays on the direct route.
 * Re-read every few minutes: disabling a proxy takes effect without restarting the worker.
 */
import { getProxyByLabel, type Executor } from "@sourcinghub/db";
import { assertPublicProxy, createFetcher, openProxy, RobotsCache, type Fetcher, type FetcherOptions, type SecretBox } from "@sourcinghub/infra";

export interface ProxyRoute {
  readonly fetcher: Fetcher;
  readonly robots: RobotsCache;
}

const REFRESH_MS = 5 * 60_000;

export function proxyRoutes(db: Executor, box: SecretBox | null, options: FetcherOptions): (label: string) => Promise<ProxyRoute | null> {
  const cache = new Map<string, { at: number; route: Promise<ProxyRoute | null> }>();
  async function open(label: string): Promise<ProxyRoute | null> {
    const record = await getProxyByLabel(db, label);
    if (!record?.enabled || !record.approvalRef || (record.sealed && !box)) return null;
    await assertPublicProxy(record);
    const fetcher = createFetcher({ ...options, proxy: openProxy(record, box!) });
    return { fetcher, robots: new RobotsCache(fetcher, "SourcingBot") };
  }
  return (label) => {
    const cached = cache.get(label);
    if (cached && Date.now() - cached.at < REFRESH_MS) return cached.route;
    void cached?.route.then((old) => old?.fetcher.close()).catch(() => undefined);
    const route = open(label).catch(() => null);
    cache.set(label, { at: Date.now(), route });
    return route;
  };
}
