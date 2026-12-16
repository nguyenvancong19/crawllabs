/**
 * Normalised value and attributes stored with each claim (`claim.norm_value`, `claim.attrs`,
 * SAD 05 §5.4). Invalid values are kept (raw) with `valid: false` so the risk rules can flag them.
 */
import { normalizePhone } from "./normalize/phone.ts";
import { registrableDomain } from "./normalize/url.ts";
import { cleanUscc, isValidUscc } from "./normalize/uscc.ts";

export interface NormalizedClaim {
  readonly normValue: string | null;
  readonly attrs: Readonly<Record<string, unknown>>;
}

export function normalizeClaim(field: string, raw: string, attrs: Readonly<Record<string, unknown>> = {}): NormalizedClaim {
  switch (field) {
    case "phone": {
      const phone = normalizePhone(raw);
      return phone
        ? { normValue: phone.e164, attrs: { ...attrs, valid: true, kind: phone.kind, area_code: phone.areaCode } }
        : { normValue: null, attrs: { ...attrs, valid: false } };
    }
    case "uscc": {
      const value = cleanUscc(raw);
      return { normValue: value, attrs: { ...attrs, valid: isValidUscc(value) } };
    }
    case "website": {
      const host = raw.includes("://") ? URL.parse(raw)?.hostname : raw.split("/", 1)[0];
      return { normValue: host ? registrableDomain(host) : null, attrs };
    }
    case "wechat":
      return { normValue: raw.replace(/\s+/g, "").toLowerCase(), attrs };
    default:
      return { normValue: null, attrs };
  }
}
