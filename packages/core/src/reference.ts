/**
 * The customer's list of suppliers it already knows (PL03 #3): values normalised exactly as the
 * supplier record stores them, so `matchReference` (supplier.ts) compares like with like.
 */
import type { ReferenceItem } from "./models.ts";
import { normalizePhone } from "./normalize/phone.ts";
import { squash } from "./normalize/text.ts";
import { registrableDomain } from "./normalize/url.ts";
import { cleanUscc, isValidUscc } from "./normalize/uscc.ts";

export type ReferenceKind = ReferenceItem["kind"];

const MAX_NAME_CHARS = 200;

function domainOf(raw: string): string | null {
  const text = raw.trim().toLowerCase();
  const host = URL.parse(text.includes("://") ? text : `https://${text}`)?.hostname;
  return host ? (registrableDomain(host) ?? host) : null;
}

/** The comparable value of one cell, or null when it is not a usable value of that kind. */
export function referenceValue(kind: ReferenceKind, raw: string): string | null {
  const text = squash(raw);
  if (!text) return null;
  switch (kind) {
    case "name":
      return text.length <= MAX_NAME_CHARS ? text : null;
    case "phone":
      return normalizePhone(text)?.e164 ?? null;
    case "domain":
      return domainOf(text);
    case "wechat":
      return text.replace(/\s+/g, "").toLowerCase();
    case "uscc": {
      const code = cleanUscc(text);
      return isValidUscc(code) ? code : null;
    }
    case "shop":
      return /^[\w-]{2,64}$/u.test(text) ? text : null;
  }
}
