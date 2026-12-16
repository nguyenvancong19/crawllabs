/** Unified Social Credit Code (统一社会信用代码), GB 32100-2015 — same algorithm as python-stdnum. */
const ALPHABET = "0123456789ABCDEFGHJKLMNPQRTUWXY";
const WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

export function cleanUscc(raw: string): string {
  return raw.replace(/[\s-]/g, "").toUpperCase();
}

function checkDigit(code: string): string {
  const total = WEIGHTS.reduce((sum, weight, i) => sum + ALPHABET.indexOf(code[i] ?? "") * weight, 0);
  return ALPHABET[(31 - (total % 31)) % 31] ?? "";
}

export function isValidUscc(raw: string): boolean {
  const code = cleanUscc(raw);
  if (code.length !== 18 || !/^\d{8}$/.test(code.slice(0, 8))) return false;
  if ([...code.slice(8)].some((char) => !ALPHABET.includes(char))) return false;
  return code[17] === checkDigit(code);
}

/** Administrative division code (characters 3–8) of a valid USCC. */
export function usccRegion6(raw: string): string | null {
  const code = cleanUscc(raw);
  return isValidUscc(code) ? code.slice(2, 8) : null;
}
