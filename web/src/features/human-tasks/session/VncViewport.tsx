import { MonitorXIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { VncStatus } from "./vnc-session";

interface VncViewportProps {
  status: VncStatus;
  failures: number;
  error: string | null;
  title: string;
  attach: (element: HTMLElement | null) => void;
  onRetry: () => void;
}

const BUSY_COPY: Partial<Record<VncStatus, string>> = {
  idle: "Đang chuẩn bị…",
  claiming: "Đang nhận việc và mở trình duyệt của profile…",
  connecting: "Đang mở trình duyệt từ xa…",
};

/**
 * The element noVNC draws into, plus an overlay for every non-live state. Key events are
 * stopped at this boundary so typing into the remote browser never triggers app shortcuts.
 */
export function VncViewport({ status, failures, error, title, attach, onRetry }: VncViewportProps) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!element) return;
    const isolate = (event: Event) => event.stopPropagation();
    const types = ["keydown", "keyup", "keypress"] as const;
    types.forEach((type) => element.addEventListener(type, isolate));
    return () => types.forEach((type) => element.removeEventListener(type, isolate));
  }, [element]);

  const ref = useCallback((node: HTMLDivElement | null) => {
    setElement(node);
    attach(node);
  }, [attach]);

  return (
    <section aria-label="Trình duyệt từ xa" className="relative isolate min-h-[60vh] overflow-hidden rounded-xl border bg-sidebar lg:min-h-0">
      <div ref={ref} title={title} data-testid="vnc-target" className="absolute inset-0 [&_canvas]:outline-none" />
      <p role="status" aria-live="polite" className="sr-only">{statusText(status, failures)}</p>
      {status !== "connected" && (
        <Overlay status={status} failures={failures} error={error} onRetry={onRetry} />
      )}
    </section>
  );
}

function statusText(status: VncStatus, failures: number): string {
  switch (status) {
    case "connected": return "Đã kết nối trình duyệt từ xa.";
    case "reconnecting": return `Mất kết nối, đang nối lại (lần ${failures}).`;
    case "unavailable": return "Không kết nối được trình duyệt từ xa.";
    case "failed": return "Không mở được việc này.";
    case "ended": return "Phiên trình duyệt từ xa đã đóng.";
    default: return BUSY_COPY[status] ?? "";
  }
}

function Overlay({ status, failures, error, onRetry }: Omit<VncViewportProps, "attach" | "title">) {
  if (status === "unavailable") return <VncPlaceholder error={error} onRetry={onRetry} />;
  const busy = BUSY_COPY[status] ?? (status === "reconnecting" ? `Mất kết nối, đang nối lại (lần ${failures})…` : null);
  return (
    <div className="absolute inset-0 grid place-items-center bg-sidebar/85 p-6 text-center text-sm text-sidebar-foreground">
      {busy ? (
        <p className="inline-flex items-center gap-2"><Spinner /> {busy}</p>
      ) : (
        <p className="max-w-sm">{status === "failed" ? error : "Phiên trình duyệt từ xa đã đóng."}</p>
      )}
    </div>
  );
}

/**
 * Shown when the WebSocket cannot be opened: the browser host is down, the Vite proxy has no
 * API behind it, or the app runs on offline mocks. Looks like an empty screen, not an error page.
 */
function VncPlaceholder({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  return (
    <div className="absolute inset-0 flex flex-col bg-sidebar text-sidebar-foreground" data-testid="vnc-placeholder">
      <div aria-hidden className="flex items-center gap-1.5 border-b border-sidebar-border px-3 py-2">
        <span className="size-2.5 rounded-full bg-sidebar-accent" />
        <span className="size-2.5 rounded-full bg-sidebar-accent" />
        <span className="size-2.5 rounded-full bg-sidebar-accent" />
        <span className="ml-3 h-4 flex-1 rounded bg-sidebar-accent/70" />
      </div>
      <div className="grid flex-1 place-items-center p-6 text-center">
        <div className="grid max-w-md justify-items-center gap-3">
          <MonitorXIcon aria-hidden className="size-10 text-sidebar-muted" />
          <p className="font-medium text-sidebar-accent-foreground">Không kết nối được màn hình trình duyệt</p>
          <p className="text-sm text-sidebar-muted">
            Máy chủ trình duyệt có thể chưa chạy hoặc mất mạng. Ở chế độ dữ liệu mẫu (mock) khung này luôn trống.
            {error ? ` (${error})` : ""}
          </p>
          <Button variant="secondary" size="sm" onClick={onRetry}><RefreshCwIcon aria-hidden /> Thử kết nối lại</Button>
        </div>
      </div>
    </div>
  );
}
