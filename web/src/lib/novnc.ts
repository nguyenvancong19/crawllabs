import type RFB from "@novnc/novnc/lib/rfb.js";

import type { VncClaim } from "@/api/types";

type RfbConstructor = typeof RFB;

/** Why a VNC connection ended; `clean` is noVNC's own flag (false = dropped or never opened). */
export interface VncDisconnectInfo {
  clean: boolean;
  reason?: string;
}

export interface VncConnectionHandlers {
  onConnect: () => void;
  onDisconnect: (info: VncDisconnectInfo) => void;
}

/** What the session needs from a live connection; keeps noVNC itself out of the React code. */
export interface VncConnection {
  focus: () => void;
  disconnect: () => void;
}

export type VncConnector = (target: HTMLElement, url: string, handlers: VncConnectionHandlers) => Promise<VncConnection>;

/**
 * WebSocket URL for a claim: same origin as the app (the API/Caddy proxies `/vnc/<host>/<profile>`
 * to the right browser). The token is single-use and only valid for this handshake.
 */
export function vncWebSocketUrl(claim: Pick<VncClaim, "vnc_url" | "vnc_token">, location: Pick<Location, "protocol" | "host">): string {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const path = claim.vnc_url.startsWith("/") ? claim.vnc_url : `/${claim.vnc_url}`;
  return `${scheme}://${location.host}${path}?token=${encodeURIComponent(claim.vnc_token)}`;
}

/**
 * noVNC's lib/ is Babel-compiled CommonJS (`exports.default = RFB`, `__esModule`). Depending on
 * the bundler's interop the dynamic import yields RFB or `{ default: RFB }` as `default`.
 */
export function rfbConstructorOf(module: { default: unknown }): RfbConstructor {
  const candidate: unknown = module.default;
  if (typeof candidate === "function") return candidate as RfbConstructor;
  if (typeof candidate === "object" && candidate !== null && "default" in candidate && typeof candidate.default === "function") {
    return candidate.default as RfbConstructor;
  }
  throw new Error("noVNC RFB not found");
}

/**
 * Open an RFB session inside `target`. noVNC is loaded on demand so it never weighs on pages
 * that do not show a remote browser. The screen scales down to fit (no horizontal scroll) and
 * the remote resolution is left alone (it is configured per profile on the browser host).
 */
export const connectVnc: VncConnector = async (target, url, handlers) => {
  const Rfb = rfbConstructorOf(await import("@novnc/novnc/lib/rfb.js"));
  const rfb = new Rfb(target, url, { shared: true });
  rfb.scaleViewport = true;
  rfb.resizeSession = false;
  rfb.viewOnly = false;
  rfb.focusOnClick = true;
  rfb.background = "transparent";

  let open = true;
  let failure: string | undefined;
  rfb.addEventListener("connect", () => handlers.onConnect());
  rfb.addEventListener("securityfailure", (event) => {
    failure = event.detail.reason ?? `security failure ${event.detail.status}`;
  });
  // The host agent injects the VNC password; a prompt here means the grant was not accepted.
  rfb.addEventListener("credentialsrequired", () => {
    failure = "credentials required";
    rfb.disconnect();
  });
  rfb.addEventListener("disconnect", (event) => {
    open = false;
    handlers.onDisconnect({ clean: event.detail.clean, reason: failure });
  });

  return {
    focus: () => rfb.focus(),
    disconnect: () => {
      if (!open) return;
      open = false;
      rfb.disconnect();
    },
  };
};
