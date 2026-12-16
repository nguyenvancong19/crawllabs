/** Only same-origin relative paths are allowed as post-login redirects (no open redirect). */
export function safeRedirect(target: string | undefined, fallback = "/runs"): string {
  if (!target || !target.startsWith("/") || target.startsWith("//") || target.startsWith("/\\")) return fallback;
  return target;
}
