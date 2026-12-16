/**
 * Byte → text for crawled pages. Chinese sites still serve GBK/GB2312 widely, often with a wrong or
 * missing header, so the order is: HTTP header, BOM, `<meta charset>`, statistical detection, UTF-8.
 * GB2312/GBK are decoded as GB18030, their superset.
 */
import chardet from "chardet";
import iconv from "iconv-lite";

const META_SCAN_BYTES = 4_096;
const META_CHARSET = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i;
const HEADER_CHARSET = /charset\s*=\s*["']?([\w.:-]+)/i;
/** Text encodings real pages use; anything else (base64, hex, utf-7…) falls through to detection. */
const TEXT_ENCODINGS = new Set([
  "utf-8", "gb18030", "big5", "utf-16le", "utf-16be", "latin1", "iso-8859-1", "shift_jis", "euc-jp", "euc-kr",
  "windows-1250", "windows-1251", "windows-1252",
]);
const ALIASES: Readonly<Record<string, string>> = {
  gb2312: "gb18030",
  gbk: "gb18030",
  "x-gbk": "gb18030",
  "gb_2312-80": "gb18030",
  cp936: "gb18030",
  big5: "big5",
  "utf8": "utf-8",
};

function normalizeLabel(label: string | null | undefined): string | null {
  if (!label) return null;
  const lower = label.trim().toLowerCase();
  const name = ALIASES[lower] ?? lower;
  return TEXT_ENCODINGS.has(name) && iconv.encodingExists(name) ? name : null;
}

function fromBom(body: Uint8Array): string | null {
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) return "utf-8";
  if (body[0] === 0xff && body[1] === 0xfe) return "utf-16le";
  if (body[0] === 0xfe && body[1] === 0xff) return "utf-16be";
  return null;
}

export interface DecodedText {
  readonly text: string;
  readonly charset: string;
}

export function detectCharset(body: Uint8Array, contentType: string | null): string {
  const head = Buffer.from(body.subarray(0, META_SCAN_BYTES)).toString("latin1");
  return (
    normalizeLabel(contentType?.match(HEADER_CHARSET)?.[1]) ??
    fromBom(body) ??
    normalizeLabel(head.match(META_CHARSET)?.[1]) ??
    normalizeLabel(chardet.detect(body)) ??
    "utf-8"
  );
}

export function decodeBody(body: Uint8Array, contentType: string | null): DecodedText {
  const charset = detectCharset(body, contentType);
  return { text: iconv.decode(Buffer.from(body), charset), charset };
}
