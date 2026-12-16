export type ContentKind = "shot" | "thumb" | "text" | "html";

/** data: URLs are only acceptable for the media type the element renders (img vs sandboxed iframe). */
const DATA_PREFIX: Record<ContentKind, string | null> = {
  shot: "data:image/", thumb: "data:image/", html: "data:text/html", text: null,
};

/**
 * Resolve a content URL returned by the API (presigned or token-carrying) for direct use.
 * Returns null for anything that is not http(s) — or a matching data: URL — so a hostile value
 * can never become `javascript:` in an img/iframe/fetch.
 */
export function resolveContentUrl(raw: string, kind: ContentKind, base = globalThis.location?.origin ?? "http://localhost"): string | null {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  const prefix = DATA_PREFIX[kind];
  return url.protocol === "data:" && prefix !== null && raw.startsWith(prefix) ? raw : null;
}
