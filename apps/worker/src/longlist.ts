/**
 * Raw longlist (HĐ 2.4, plan "đầu tuần 2"): one row per site found in a run, before scoring.
 * Pages of the same registrable domain are merged; the counterfeit flag reuses the COUNTERFEIT_KW
 * risk rule's pattern on titles, snippets and claims. CSV is UTF-8 with BOM, formula-safe.
 */
import { compileRuleRegex, type RiskConfig } from "@sourcinghub/core";
import type { Executor } from "@sourcinghub/db";
import { sql } from "kysely";

export interface LonglistRow {
  readonly domain: string;
  readonly sources: string;
  readonly queries: number;
  readonly pages: number;
  readonly names: string;
  readonly phones: string;
  readonly uscc: string;
  readonly addresses: string;
  readonly urls: string;
  readonly counterfeitSignal: string;
}

const COUNTERFEIT_RULE = "COUNTERFEIT_KW";

function counterfeitPattern(risk: RiskConfig): string | null {
  const rule = risk.rules.find((r) => r.id === COUNTERFEIT_RULE);
  const pattern = rule?.when.any_claim_or_text_matches ?? rule?.when.text_matches;
  return typeof pattern === "string" ? pattern : null;
}

export async function buildRawLonglist(db: Executor, runId: number, risk: RiskConfig): Promise<LonglistRow[]> {
  const { rows } = await sql<{
    domain: string;
    sources: string[];
    queries: string;
    pages: string;
    names: string[] | null;
    phones: string[] | null;
    uscc: string[] | null;
    addresses: string[] | null;
    urls: string[];
    texts: string[] | null;
    risk_keywords: string[] | null;
  }>`
    WITH pages AS (
      SELECT e.id, CASE WHEN h.source = 'alibaba1688' THEN substring(h.url from '^https?://([^/]+)') ELSE e.domain END AS domain,
        CASE WHEN h.source = 'alibaba1688' THEN h.url ELSE coalesce(e.final_url, e.url) END AS url, h.id AS hit_id, h.source, h.title, h.snippet
      FROM evidence e JOIN raw_hit h ON h.id = e.raw_hit_id
      WHERE e.run_id = ${runId} AND e.domain IS NOT NULL
    )
    SELECT p.domain,
      array_agg(DISTINCT p.source ORDER BY p.source) AS sources,
      (SELECT count(DISTINCT q.query_log_id) FROM raw_hit_query q WHERE q.raw_hit_id IN (SELECT hit_id FROM pages p2 WHERE p2.domain = p.domain)) AS queries,
      count(DISTINCT p.id) AS pages,
      array_agg(DISTINCT c.raw_value ORDER BY c.raw_value) FILTER (WHERE c.field IN ('legal_name', 'company_name')) AS names,
      array_agg(DISTINCT coalesce(c.norm_value, c.raw_value) ORDER BY coalesce(c.norm_value, c.raw_value)) FILTER (WHERE c.field = 'phone') AS phones,
      array_agg(DISTINCT coalesce(c.norm_value, c.raw_value) ORDER BY coalesce(c.norm_value, c.raw_value)) FILTER (WHERE c.field = 'uscc') AS uscc,
      array_agg(DISTINCT c.raw_value ORDER BY c.raw_value) FILTER (WHERE c.field = 'address') AS addresses,
      array_agg(DISTINCT p.url ORDER BY p.url) AS urls,
      array_remove(array_agg(DISTINCT concat_ws(' ', p.title, p.snippet, c.raw_value, c.quote)), '') AS texts,
      array_agg(DISTINCT c.raw_value) FILTER (WHERE c.field = 'risk_keyword') AS risk_keywords
    FROM pages p LEFT JOIN claim c ON c.evidence_id = p.id
    GROUP BY p.domain
    ORDER BY p.domain
  `.execute(db);

  const pattern = counterfeitPattern(risk);
  const regex = pattern ? compileRuleRegex(pattern) : null;
  const join = (values: readonly string[] | null) => (values ?? []).join(" | ");
  return rows.map((row) => {
    const hit = row.risk_keywords?.[0] ?? (regex ? (row.texts ?? []).map((text) => regex.exec(text)?.[0]).find(Boolean) : undefined);
    return {
      domain: row.domain,
      sources: row.sources.join(" | "),
      queries: Number(row.queries),
      pages: Number(row.pages),
      names: join(row.names),
      phones: join(row.phones),
      uscc: join(row.uscc),
      addresses: join(row.addresses),
      urls: join(row.urls),
      counterfeitSignal: hit ?? "",
    };
  });
}

const HEADERS: readonly [keyof LonglistRow, string][] = [
  ["domain", "Domain"],
  ["sources", "Nguồn"],
  ["queries", "Số truy vấn"],
  ["pages", "Số trang"],
  ["names", "Tên công ty"],
  ["phones", "SĐT"],
  ["uscc", "Mã tín dụng (USCC)"],
  ["addresses", "Địa chỉ"],
  ["urls", "URL"],
  ["counterfeitSignal", "Từ khóa hàng nhái"],
];

/**
 * Excel formula injection: values starting with = + - @ (or tab/CR) get an apostrophe — except plain
 * numbers such as E.164 phones (`+862087654321`, `+86 20 8765 4321`), which no spreadsheet evaluates.
 */
function cell(value: string | number): string {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^[+-]?\d[\d ]*$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: readonly LonglistRow[]): string {
  const lines = [HEADERS.map(([, label]) => cell(label)).join(","), ...rows.map((row) => HEADERS.map(([key]) => cell(row[key])).join(","))];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
