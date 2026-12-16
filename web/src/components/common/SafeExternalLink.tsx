import { ExternalLinkIcon } from "lucide-react";

import { cn } from "@/lib/utils";

export function isSafeHttpUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Links to crawled third-party URLs. Only http(s) becomes a link; anything else
 * (javascript:, data:, malformed) is shown as plain text.
 */
export function SafeExternalLink({ href, children, className }: { href: string | null | undefined; children?: React.ReactNode; className?: string }) {
  const label = children ?? href;
  if (!isSafeHttpUrl(href)) {
    return <span className={cn("break-all", className)}>{label}</span>;
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" title={href}
      className={cn("inline-flex items-center gap-1 break-all text-primary underline-offset-2 hover:underline", className)}>
      {label}
      <ExternalLinkIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="sr-only">(mở trong tab mới)</span>
    </a>
  );
}
