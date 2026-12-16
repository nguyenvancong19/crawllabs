import { describe, expect, it } from "vitest";

import { addressKey, parseAddress } from "../src/normalize/address.ts";
import { legalNameNorm, nameCore } from "../src/normalize/name.ts";
import { normalizePhone, type PhoneKind } from "../src/normalize/phone.ts";
import { canon, squash } from "../src/normalize/text.ts";
import { DEFAULT_STRIP_PARAMS, decodeBingCk, normalizeUrl, registrableDomain, urlSha256 } from "../src/normalize/url.ts";
import { cleanUscc, isValidUscc, usccRegion6 } from "../src/normalize/uscc.ts";

const VALID_USCC = "91350100M000100Y43";
const b64url = (text: string) => Buffer.from(text).toString("base64url");

describe("text", () => {
  it("converts traditional to simplified and full width", () => {
    expect(canon("廣州某某貿易有限公司")).toBe("广州某某贸易有限公司");
    expect(canon("ＡＢＣ１２３")).toBe("ABC123");
  });
  it("removes whitespace and zero-width characters", () => {
    expect(canon(" 电话：​020 - 8765\t4321\n")).toBe("电话:020-87654321");
  });
  it("squash keeps word boundaries", () => {
    expect(squash("  Estee   Lauder\n\t批发 ")).toBe("Estee Lauder 批发");
  });
});

describe("url", () => {
  it.each([
    ["HTTPS://WWW.Example.COM/Path/?b=2&a=1#frag", "https://example.com/Path?a=1&b=2"],
    ["http://example.com:80/", "http://example.com/"],
    ["https://example.com/p?utm_source=baidu&spm=a.b&id=7&from=x", "https://example.com/p?id=7"],
    ["https://shop1.1688.com/page/contactinfo.htm?tracelog=abc", "https://shop1.1688.com/page/contactinfo.htm"],
    ["https://例子.中国/路径", "https://xn--fsqu00a.xn--fiqs8s/%E8%B7%AF%E5%BE%84"],
  ])("normalizes %s", (raw, expected) => {
    expect(normalizeUrl(raw, DEFAULT_STRIP_PARAMS)).toBe(expected);
  });

  it("is idempotent", () => {
    const once = normalizeUrl("https://www.a.cn/x/?utm_medium=1&q=口红");
    expect(normalizeUrl(once)).toBe(once);
  });

  it.each(["ftp://a.cn/x", "javascript:alert(1)", "https://user:pw@a.cn/", "not a url"])("rejects %s", (raw) => {
    expect(() => normalizeUrl(raw)).toThrow(/URL/);
  });

  it("hashes to stable hex", () => {
    expect(urlSha256("https://example.com/")).toMatch(/^[0-9a-f]{64}$/);
    expect(urlSha256("https://example.com/")).toBe(urlSha256("https://example.com/"));
  });

  it("decodes Bing click-tracking links", () => {
    const target = "https://www.supplier.cn/contact?id=1";
    expect(decodeBingCk(`https://www.bing.com/ck/a?!&&p=abc&u=a1${b64url(target)}&ntb=1`)).toBe(target);
  });

  it.each([
    "https://www.bing.com/search?q=x",
    "https://www.bing.com/ck/a?u=b1aGVsbG8",
    `https://www.bing.com/ck/a?u=a1${b64url("javascript:x")}`,
  ])("ignores non-redirect or unsafe target %s", (raw) => {
    expect(decodeBingCk(raw)).toBeNull();
  });

  it.each([
    ["www.gz-supplier.com.cn", "gz-supplier.com.cn"],
    ["shop123.1688.com", "1688.com"],
    ["localhost", null],
  ])("registrable domain of %s", (host, expected) => {
    expect(registrableDomain(host)).toBe(expected);
  });
});

describe("phone & uscc", () => {
  it.each<[string, string, PhoneKind, string | null]>([
    ["020-8765 4321", "+862087654321", "fixed", "020"],
    ["(020)87654321", "+862087654321", "fixed", "020"],
    ["+86 138 0013 8000", "+8613800138000", "mobile", null],
    ["13800138000", "+8613800138000", "mobile", null],
    ["400-123-4567", "+864001234567", "toll_free", null],
    ["800 820 8820", "+868008208820", "toll_free", null],
    ["0755-26543210", "+8675526543210", "fixed", "0755"],
  ])("normalizes %s", (raw, e164, kind, areaCode) => {
    expect(normalizePhone(raw)).toEqual({ e164, kind, areaCode });
  });

  it.each(["12345", "abc", "", "1380013800"])("rejects %s", (raw) => {
    expect(normalizePhone(raw)).toBeNull();
  });

  it("cleans and validates USCC", () => {
    expect(cleanUscc(" 9135 0100-m000100y43 ")).toBe(VALID_USCC);
    expect(isValidUscc(VALID_USCC)).toBe(true);
    expect(isValidUscc("91440101MA59TNF34Q")).toBe(true);
    expect(usccRegion6(VALID_USCC)).toBe("350100");
  });

  it.each(["91350100M000100Y44", "91350100M000100Y4", "ABCDEFGHIJKLMNOPQR", ""])("rejects USCC %s", (raw) => {
    expect(isValidUscc(raw)).toBe(false);
    expect(usccRegion6(raw)).toBeNull();
  });
});

describe("name & address", () => {
  it.each([
    ["广州市某某贸易有限公司", "某某贸易"],
    ["廣州某某貿易有限責任公司", "某某贸易"],
    ["某某化妆品商行", "某某化妆品"],
    ["广东某某供应链管理股份有限公司（广州分公司）", "某某供应链管理"],
    ["Estee Lauder Trading Co., Ltd.", "esteelaudertrading"],
  ])("name core of %s", (raw, core) => {
    expect(nameCore(raw)).toBe(core);
  });

  it("keeps full legal name canonical", () => {
    expect(legalNameNorm(" 廣州某某貿易有限公司 ")).toBe("广州某某贸易有限公司");
  });

  it.each([
    ["广东省广州市白云区石井街道庆丰路1号", "广东", "广州", "白云", "石井街道庆丰路1号"],
    ["广州市越秀区解放南路8号A栋", null, "广州", "越秀", "解放南路8号A栋"],
    ["上海市浦东新区张江路99号", "上海", "上海", "浦东新", "张江路99号"],
    ["深圳市宝安区西乡街道", null, "深圳", "宝安", "西乡街道"],
    ["浙江省义乌市福田街道", "浙江", "义乌", null, "福田街道"],
  ])("parses %s", (raw, province, city, district, rest) => {
    expect(parseAddress(raw)).toEqual({ province, city, district, rest });
  });

  it("address key is stable and canonical", () => {
    const a = parseAddress("广州市 越秀区 解放南路８号");
    const b = parseAddress("廣州市越秀區解放南路8號");
    expect(addressKey(a)).toBe("|广州|越秀|解放南路8号");
    expect(addressKey(b)).toBe(addressKey(a));
  });
});
