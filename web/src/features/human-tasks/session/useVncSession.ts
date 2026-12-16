import { useCallback, useEffect, useRef, useState } from "react";

import type { VncClaim } from "@/api/types";
import { connectVnc, vncWebSocketUrl, type VncConnector } from "@/lib/novnc";

import { INITIAL_VNC_STATE, VncSession, type VncSessionState } from "./vnc-session";

export interface UseVncSessionOptions {
  /** POST claim (or login-session); must return a fresh single-use token on every call. */
  claim: () => Promise<VncClaim>;
  /** false stops the session (task resolved / released / expired). */
  enabled: boolean;
  connector?: VncConnector;
  maxFailures?: number;
  retryDelay?: (attempt: number) => number;
}

export interface UseVncSession extends VncSessionState {
  /** Callback ref for the element noVNC draws into. */
  attach: (element: HTMLElement | null) => void;
  retry: () => void;
  focus: () => void;
  /** Stop for good (after resolve/release succeeded). */
  end: () => void;
  /** Around resolve/release: the server closing the socket is expected; resume() reconnects if needed. */
  hold: () => void;
  resume: () => void;
}

/** React binding for VncSession: one session per mounted target element while `enabled`. */
export function useVncSession({ claim, enabled, connector = connectVnc, maxFailures, retryDelay }: UseVncSessionOptions): UseVncSession {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [state, setState] = useState<VncSessionState>(INITIAL_VNC_STATE);
  const sessionRef = useRef<VncSession | null>(null);
  const claimRef = useRef(claim);
  const configRef = useRef({ connector, maxFailures, retryDelay });

  useEffect(() => {
    claimRef.current = claim;
    configRef.current = { connector, maxFailures, retryDelay };
  });

  useEffect(() => {
    if (!enabled || !target) return;
    const config = configRef.current;
    const session = new VncSession({
      target,
      claim: () => claimRef.current(),
      connector: config.connector,
      wsUrl: (c) => vncWebSocketUrl(c, window.location),
      onState: setState,
      maxFailures: config.maxFailures,
      retryDelay: config.retryDelay,
    });
    sessionRef.current = session;
    session.start();
    return () => {
      session.stop();
      if (sessionRef.current === session) sessionRef.current = null;
    };
  }, [enabled, target]);

  const retry = useCallback(() => sessionRef.current?.retry(), []);
  const focus = useCallback(() => sessionRef.current?.focus(), []);
  const end = useCallback(() => sessionRef.current?.stop(), []);
  const hold = useCallback(() => sessionRef.current?.hold(), []);
  const resume = useCallback(() => sessionRef.current?.resume(), []);

  return { ...state, attach: setTarget, retry, focus, end, hold, resume };
}
