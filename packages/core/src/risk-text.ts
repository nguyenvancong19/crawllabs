/**
 * Whether a risk keyword on a page is an offer. A line that warns about fakes or asks how to spot
 * them ("高仿化妆品背后隐藏了什么？") is not, nor "1:1" inside a time or a number ("11:16").
 */
const ABOUT_FAKES = /[?？]|辨别|鉴别|识别|打假|揭秘|曝光|警惕|谨防|背后|真假/u;
const ONE_TO_ONE = /^1[:：]1$/u;
const STANDALONE_ONE_TO_ONE = /(?:^|[^0-9])1[:：]1(?:[^0-9]|$)/u;

export function isAboutFakes(line: string): boolean {
  return ABOUT_FAKES.test(line);
}

/** Stored `risk_keyword` claims are judged again on every recompute, like addresses. */
export function isRiskOffer(value: string, quote: string): boolean {
  if (isAboutFakes(quote)) return false;
  return !ONE_TO_ONE.test(value.trim()) || STANDALONE_ONE_TO_ONE.test(quote);
}
