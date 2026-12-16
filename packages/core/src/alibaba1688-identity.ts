/** Portable identity matching. No runtime imports: also loaded by browser-host's lean image. */
export interface Search1688Identity { brands: string[][]; products: string[][]; modifiers: string[] }
export type Search1688Match = "exact" | "format" | "core" | "different";
const clean = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
export function includes1688Term(text: string, term: string): boolean {
  const value = clean(text), needle = clean(term);
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${/^[a-z0-9]/i.test(needle) ? "(?<![a-z0-9])" : ""}${escaped}${/[a-z0-9]$/i.test(needle) ? "(?![a-z0-9])" : ""}`, "iu").test(value);
}
/** Spaces between Han characters and an isolated Han + Han separator may differ on 1688.
 * Literal + in Latin/product identifiers stays significant (C++, A+B, SPF50+). */
const formatted = (value: string) => clean(value).replace(/(?<=\p{Script=Han})\s*\+\s*(?=\p{Script=Han})/gu, " ")
  .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, "");
export function assess1688Keyword(expected: string, actual: string, identity?: Search1688Identity): Search1688Match {
  if (clean(expected) === clean(actual)) return "exact";
  if (formatted(expected) === formatted(actual)) return "format";
  if (!identity?.brands.length || !identity.products.length) return "different";
  // Bind both strings to the SAME brand and product group; never accept another selected brand.
  const brand = identity.brands.find(group => group.some(term => includes1688Term(expected, term)) && group.some(term => includes1688Term(actual, term)));
  const product = identity.products.find(group => group.some(term => includes1688Term(expected, term)) && group.some(term => includes1688Term(actual, term)));
  if (!brand || !product) return "different";
  const remainder = (value: string) => {
    let rest = clean(value).replace(/(?<=\p{Script=Han})\s*\+\s*(?=\p{Script=Han})/gu, " ");
    const terms = [...brand, ...product, ...identity.modifiers].map(clean).filter(Boolean).sort((a, b) => b.length - a.length);
    for (const term of terms) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      rest = rest.replace(new RegExp(`${/^[a-z0-9]/i.test(term) ? "(?<![a-z0-9])" : ""}${escaped}${/[a-z0-9]$/i.test(term) ? "(?![a-z0-9])" : ""}`, "giu"), " ");
    }
    return rest.replace(/\s+/gu, "");
  };
  return remainder(expected) === remainder(actual) ? "core" : "different";
}
