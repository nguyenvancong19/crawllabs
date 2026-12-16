/**
 * Input preparation for the `extract` task (SAD 06 §6.3): the page text, trimmed to the token budget.
 * When it does not fit, lines carrying contact facts (phone, address, company, USCC, brand words) are
 * kept first, then the rest from the top, always in original order so quotes stay verbatim.
 */
const CJK = new RegExp("[\\u3400-\\u9fff\\uf900-\\ufaff\\u3000-\\u303f\\uff00-\\uffef]", "gu");

/** Conservative token estimate: one token per CJK character, one per four other characters. */
export function estimateTokens(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  return cjk + Math.ceil((text.length - cjk) / 4);
}

const CONTACT = /电话|手机|热线|座机|传真|tel|phone|mobile|微信|wechat|邮箱|email|地址|厂址|公司|有限|信用代码|税号|联系人|成立|注册|代理|批发|经销|授权|仓库|供应链|进出口|\d{3,4}[-\s]?\d{7,8}|1[3-9]\d{9}/i;

/** Longest prefix of `text` within the token budget. */
function clipToTokens(text: string, maxTokens: number): string {
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (estimateTokens(text.slice(0, mid)) <= maxTokens) low = mid;
    else high = mid - 1;
  }
  return text.slice(0, low);
}

export function prepareExtractInput(text: string, maxTokens: number, priorityWords: readonly string[] = []): string {
  if (estimateTokens(text) <= maxTokens) return text;
  const lines = text.split("\n");
  const words = priorityWords.filter(Boolean).map((w) => w.toLowerCase());
  const priority = (line: string) => CONTACT.test(line) || words.some((w) => line.toLowerCase().includes(w));
  const keep = new Set<number>();
  let budget = maxTokens;
  const take = (i: number) => {
    const cost = estimateTokens(lines[i]!) + 1;
    if (keep.has(i) || cost > budget) return;
    keep.add(i);
    budget -= cost;
  };
  lines.forEach((line, i) => priority(line) && take(i));
  lines.forEach((_, i) => take(i));
  if (keep.size === 0) return clipToTokens(text, maxTokens); // every line alone is over budget
  return lines.filter((_, i) => keep.has(i)).join("\n");
}
