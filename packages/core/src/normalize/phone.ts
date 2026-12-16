/** Chinese phone normalisation to E.164 (SAD 05 §5.4). */
import { parsePhoneNumberFromString } from "libphonenumber-js/max";

export type PhoneKind = "mobile" | "fixed" | "toll_free";

export interface PhoneInfo {
  readonly e164: string;
  readonly kind: PhoneKind;
  readonly areaCode: string | null;
}

const TOLL_FREE = /^(?:\+?86)?([48]00\d{7})$/;
const NON_DIGITS = /[^\d+]/g;

/** Mainland area codes: 10 and 2x are two digits, everything else three (e.g. 020, 0755). */
function areaCodeOf(nationalNumber: string): string {
  const length = nationalNumber.startsWith("10") || nationalNumber.startsWith("2") ? 2 : 3;
  return `0${nationalNumber.slice(0, length)}`;
}

export function normalizePhone(raw: string, region: "CN" = "CN"): PhoneInfo | null {
  const digits = raw.replace(NON_DIGITS, "");
  if (!digits) return null;
  const tollFree = TOLL_FREE.exec(digits);
  if (tollFree) return { e164: `+86${tollFree[1]}`, kind: "toll_free", areaCode: null };
  const number = parsePhoneNumberFromString(digits, region);
  if (!number?.isValid()) return null;
  const national = String(number.nationalNumber);
  const type = number.getType();
  if (type === "MOBILE" || (type === "FIXED_LINE_OR_MOBILE" && national.startsWith("1"))) {
    return { e164: number.number, kind: "mobile", areaCode: null };
  }
  return { e164: number.number, kind: "fixed", areaCode: areaCodeOf(national) };
}
