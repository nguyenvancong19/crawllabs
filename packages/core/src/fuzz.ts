/** String similarity compatible with rapidfuzz `fuzz.ratio` / `fuzz.token_set_ratio` (0–100). */

function lcsLength(a: readonly string[], b: readonly string[]): number {
  let previous = new Array<number>(b.length + 1).fill(0);
  for (const charA of a) {
    const current = new Array<number>(b.length + 1).fill(0);
    for (let j = 0; j < b.length; j++) {
      current[j + 1] = charA === b[j] ? (previous[j] ?? 0) + 1 : Math.max(previous[j + 1] ?? 0, current[j] ?? 0);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** Normalised indel similarity: 2·LCS / (|a| + |b|) · 100. */
export function ratio(a: string, b: string): number {
  const left = [...a];
  const right = [...b];
  const total = left.length + right.length;
  if (total === 0) return 100;
  return (200 * lcsLength(left, right)) / total;
}

function tokens(text: string): Set<string> {
  return new Set(text.split(/\s+/).filter(Boolean));
}

export function tokenSetRatio(a: string, b: string): number {
  const left = tokens(a);
  const right = tokens(b);
  if (left.size === 0 || right.size === 0) return 0;
  const intersect = [...left].filter((t) => right.has(t)).sort();
  const diffAB = [...left].filter((t) => !right.has(t)).sort();
  const diffBA = [...right].filter((t) => !left.has(t)).sort();
  if (intersect.length > 0 && (diffAB.length === 0 || diffBA.length === 0)) return 100;
  const sect = intersect.join(" ");
  const sectAB = [sect, diffAB.join(" ")].filter(Boolean).join(" ");
  const sectBA = [sect, diffBA.join(" ")].filter(Boolean).join(" ");
  const candidates = [ratio(sectAB, sectBA)];
  if (sect) candidates.push(ratio(sect, sectAB), ratio(sect, sectBA));
  return Math.max(...candidates);
}
