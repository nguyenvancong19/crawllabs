import { afterEach, expect, it } from "vitest";
import { readCompanyCards } from "../../../apps/browser-host/src/company-dom";
const card = (id: string, product = "兰蔻 口红") => `<article class="company-item"><a class="company-name" href="https://${id}.1688.com/">公司 ${id}</a><a href="https://detail.1688.com/offer/123.html">${product}</a></article>`;
afterEach(() => { document.body.innerHTML = ""; });
it("collects cards from result roots, preserves per-company evidence and deduplicates", () => {
  document.body.innerHTML = `<section class="company-list">${card("one")}${card("two", "其他 洗面奶")}</section><nav>${card("nav")}</nav><aside>${card("aside")}</aside><div class="recommend">${card("recommend")}</div><div data-ad>${card("advert")}</div>`;
  const result = readCompanyCards();
  expect(result.cards).toBe(2);
  expect(result.links.map(link => link.url)).toEqual(["https://one.1688.com/", "https://two.1688.com/"]);
  expect(result.links[0]!.context).not.toContain("洗面奶");
});
it("does not combine brand and product from separate product previews", () => {
  document.body.innerHTML = `<div class="company-list"><div class="company-card"><a class="company-name" href="https://one.1688.com/">某公司</a><a href="https://detail.1688.com/offer/1.html">兰蔻 口红</a><a href="https://detail.1688.com/offer/2.html">其他 洗面奶</a></div></div>`;
  const result = readCompanyCards();
  expect(result.links).toHaveLength(2);
  expect(result.links.some(link => link.context.includes("兰蔻") && link.context.includes("洗面奶"))).toBe(false);
});
it("refuses ambiguous multi-shop blocks, hidden cards, unsafe links and page-wide links", () => {
  document.body.innerHTML = `<div class="company-list"><div class="company-item"><a href="https://one.1688.com/">A</a><a href="https://two.1688.com/">B</a></div><div hidden>${card("hidden")}</div><div style="display:none">${card("invisible")}</div><div class="company-item"><a href="https://one.1688.com.evil.test/">fake</a></div></div><a href="https://outside.1688.com/">outside result list</a>`;
  expect(readCompanyCards().links).toEqual([]);
});
it("extracts a bounded unlabelled single-shop list item and active pagination", () => {
  document.body.innerHTML = `<div class="company-list"><li><a href="https://one.1688.com/">公司 兰蔻 口红</a></li></div><div class="pagination"><span class="active">2</span></div>`;
  expect(readCompanyCards()).toMatchObject({ cards: 1, active_page: 2, links: [{ url: "https://one.1688.com/" }] });
});
it("does not interpret a missing result container as a confirmed empty result", () => {
  document.body.innerHTML = "<main>没有找到相关结果</main>";
  expect(readCompanyCards()).toEqual({ cards: 0, links: [], active_page: null });
});
it("executes as an isolated serialized browser function without module closures", () => {
  document.body.innerHTML = `<div class="company-list">${card("isolated")}</div>`;
  const execute = new Function(`return (${readCompanyCards.toString()})()`);
  expect(execute()).toMatchObject({ cards: 1, links: [{ url: "https://isolated.1688.com/" }] });
});
it("drops a hidden product preview instead of borrowing its brand evidence", () => {
  document.body.innerHTML = `<div class="company-list"><div class="company-item"><a class="company-name" href="https://one.1688.com/">某公司</a><a style="display:none" href="https://detail.1688.com/offer/1.html">兰蔻 洗面奶</a><a href="https://detail.1688.com/offer/2.html">其他 口红</a></div></div>`;
  const result = readCompanyCards();
  expect(result.links).toHaveLength(1);
  expect(result.links[0]!.context).not.toContain("兰蔻");
});
