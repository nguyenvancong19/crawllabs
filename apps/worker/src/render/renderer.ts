/**
 * Screenshots through the browser pool (Playwright `run-server`, SAD 03 §3.2).
 *
 * Network policy is enforced by the egress proxy every browser context must use (redirect hops,
 * WebSockets and DNS all go through it and are checked + pinned). On top of that, as defence in
 * depth: request interception with the same policy, WebSockets closed, WebRTC removed from pages
 * (UDP does not use the proxy), downloads and service workers off, an honest User-Agent, and a
 * clipped capture so hostile pages cannot force huge images.
 */
import { DEFAULT_USER_AGENT, isPublicAddress, resolveAllowed, type AddressPolicy, DEFAULT_ALLOWED_PORTS } from "@sourcinghub/infra";
import { chromium, type Browser } from "playwright-core";

import { startEgressProxy, type EgressProxy } from "./egress-proxy.ts";

export interface Screenshot {
  /** HTTP status of the main document, or null when the browser did not report one. */
  readonly status: number | null;
  readonly png: Uint8Array;
}

export interface Renderer {
  /** PNG of the top `maxHeight` pixels of `url`. */
  screenshot(url: string, maxHeight: number): Promise<Screenshot>;
  close(): Promise<void>;
}

export interface PlaywrightRendererOptions {
  /** `ws://browser-pool:3000/<secret path>/` — when absent a local Chromium is launched (development). */
  readonly wsEndpoint?: string;
  readonly allowAddress?: AddressPolicy;
  readonly allowedPorts?: readonly number[];
  readonly timeoutMs?: number;
  readonly viewport?: { readonly width: number; readonly height: number };
  /** Where the pool reaches this worker's egress proxy (`0.0.0.0` bind + this host), when remote. */
  readonly proxyBindHost?: string;
  readonly proxyAdvertisedHost?: string;
  readonly userAgent?: string;
}

const CONNECT_TIMEOUT_MS = 15_000;
/** Local launches get the flags too; a remote pool must be started with the same ones (deploy/). */
export const BROWSER_ARGS = ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-features=WebRtcHideLocalIpsWithMdns"];
const NO_WEBRTC = `for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCIceCandidate"]) {
  try { Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false }); } catch {}
}`;

export function createPlaywrightRenderer(options: PlaywrightRendererOptions = {}): Renderer {
  const allow = options.allowAddress ?? isPublicAddress;
  const ports = new Set(options.allowedPorts ?? DEFAULT_ALLOWED_PORTS);
  const timeout = options.timeoutMs ?? 30_000;
  const viewport = options.viewport ?? { width: 1366, height: 900 };
  let browser: Promise<Browser> | null = null;
  let proxy: Promise<EgressProxy> | null = null;

  const connectBrowser = () => {
    if (!browser) {
      const attempt = options.wsEndpoint
        ? chromium.connect(options.wsEndpoint, { timeout: CONNECT_TIMEOUT_MS })
        : chromium.launch({ args: BROWSER_ARGS, timeout: CONNECT_TIMEOUT_MS });
      browser = attempt.then((b) => {
        // A restarted pool or a crashed Chromium must not leave the renderer dead until the process restarts.
        b.on("disconnected", () => {
          if (browser === attempt) browser = null;
        });
        return b;
      });
      browser.catch(() => (browser = null));
    }
    return browser;
  };
  const egress = () => {
    proxy ??= startEgressProxy({ allowAddress: allow, allowedPorts: [...ports], host: options.proxyBindHost ?? "127.0.0.1" });
    return proxy;
  };

  async function permitted(raw: string): Promise<boolean> {
    const url = URL.parse(raw);
    if (!url) return false;
    if (url.protocol === "data:" || url.protocol === "blob:") return true;
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    if (!ports.has(port)) return false;
    return resolveAllowed(url.hostname, allow).then(
      () => true,
      () => false,
    );
  }

  return {
    async screenshot(url, maxHeight) {
      const context = await (await connectBrowser()).newContext({
        viewport,
        locale: "zh-CN",
        userAgent: options.userAgent ?? DEFAULT_USER_AGENT,
        javaScriptEnabled: true,
        serviceWorkers: "block",
        acceptDownloads: false,
        proxy: (await egress()).settings(options.proxyAdvertisedHost),
      });
      try {
        await context.addInitScript(NO_WEBRTC);
        await context.routeWebSocket(/.*/, (ws) => ws.close());
        await context.route("**/*", async (route) => {
          if (await permitted(route.request().url())) await route.continue();
          else await route.abort("blockedbyclient");
        });
        const page = await context.newPage();
        const response = await page.goto(url, { waitUntil: "load", timeout });
        await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
        const height = Number(await page.evaluate("Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)"));
        const png = await page.screenshot({
          type: "png",
          fullPage: true,
          clip: { x: 0, y: 0, width: viewport.width, height: Math.max(1, Math.min(height, maxHeight)) },
          timeout,
        });
        return { status: response?.status() ?? null, png };
      } finally {
        await context.close().catch(() => undefined);
      }
    },
    async close() {
      const [b, p] = [browser, proxy];
      browser = null;
      proxy = null;
      await (await b?.catch(() => null))?.close();
      await (await p?.catch(() => null))?.close();
    },
  };
}
