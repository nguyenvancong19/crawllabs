import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

import { circuitGate, claimProbe, closedCircuit, effectiveState, recordFailure, recordSuccess } from "../src/circuit.ts";
import { checkQuotes, extractionSchema } from "../src/extraction.ts";
import { budgetConfigSchema, llmConfigIssues, llmConfigSchema, notifyConfigSchema, splitModel } from "../src/ops-config.ts";

const defaults = (name: string) => parse(readFileSync(fileURLToPath(new URL(`../../../config/defaults/${name}`, import.meta.url)), "utf8"));

describe("circuit breaker", () => {
  const policy = { failureThreshold: 3, cooldownS: 60, maxCooldownS: 200 };
  const t0 = new Date("2026-10-11T00:00:00Z");
  const at = (s: number) => new Date(t0.getTime() + s * 1_000);

  it("opens after the threshold and backs off exponentially up to the cap", () => {
    let c = closedCircuit(policy);
    for (let i = 0; i < 3; i++) c = recordFailure(c, "TIMEOUT", at(i), policy);
    expect(c).toMatchObject({ state: "open", cooldownS: 60, openUntil: at(62) });
    expect(circuitGate(c, at(10))).toEqual({ allowed: false, openUntil: at(62) });
    expect(effectiveState(c, at(62))).toBe("half_open");

    c = recordFailure(c, "TIMEOUT", at(62), policy);
    expect(c).toMatchObject({ state: "open", cooldownS: 120 });
    c = recordFailure(c, "TIMEOUT", at(200), policy);
    expect(c.cooldownS).toBe(200);
  });

  it("closes after a successful probe and ignores late successes while open", () => {
    let c = closedCircuit(policy);
    for (let i = 0; i < 3; i++) c = recordFailure(c, "HTTP_5XX", at(0), policy);

    expect(recordSuccess(c, at(10), policy)).toBe(c);
    expect(recordFailure(c, "HTTP_5XX", at(10), policy)).toMatchObject({ state: "open", consecutiveFailures: 4, openUntil: at(60) });
    expect(recordSuccess(c, at(61), policy)).toEqual(closedCircuit(policy));
  });

  it("hands the half-open probe to one caller until it reports or its claim expires", () => {
    let c = closedCircuit(policy);
    for (let i = 0; i < 3; i++) c = recordFailure(c, "x", at(0), policy);

    expect(claimProbe(c, at(30), policy)).toBeNull();
    const probing = claimProbe(c, at(60), { ...policy, probeTimeoutS: 30 })!;
    expect(probing).toMatchObject({ state: "half_open", openUntil: at(90) });
    expect(circuitGate(probing, at(70))).toEqual({ allowed: false, openUntil: at(90) });
    expect(claimProbe(probing, at(70), policy)).toBeNull();
    expect(claimProbe(probing, at(91), policy)?.state).toBe("half_open");
    expect(recordFailure(probing, "x", at(75), policy)).toMatchObject({ state: "open", cooldownS: 120 });
    expect(circuitGate(closedCircuit(policy), at(0))).toEqual({ allowed: true, state: "closed" });
  });

  it("resets the failure count on success while closed", () => {
    const c = recordFailure(closedCircuit(policy), "x", at(0), policy);
    expect(recordSuccess(c, at(1), policy).consecutiveFailures).toBe(0);
  });
});

describe("quote check", () => {
  const page = "广州某某贸易有限公司\n联系电话：020-8765 4321\n統一社會信用代碼：91440101MA59TNF34Q\n地址：广州市越秀区解放南路8号";
  const q = (value: string, quote: string) => ({ value, quote });

  it("keeps fields whose quote is on the page and contains the value", () => {
    const extraction = extractionSchema.parse({
      is_relevant: true,
      legal_name: q("广州某某贸易有限公司", "广州某某贸易有限公司"),
      phones: [q("+86 20 8765 4321", "联系电话：020-8765 4321"), q("13800138000", "联系电话：020-8765 4321")],
      uscc: q("91440101ma59tnf34q", "统一社会信用代码：91440101MA59TNF34Q"),
      address: q("广州市越秀区解放南路9号", "地址：广州市越秀区解放南路8号"),
      brands: [q("雅诗兰黛", "我们代理雅诗兰黛")],
    });

    const { extraction: kept, dropped } = checkQuotes(extraction, page);

    expect(kept.legal_name?.value).toBe("广州某某贸易有限公司");
    expect(kept.phones.map((p) => p.value)).toEqual(["+86 20 8765 4321"]);
    expect(kept.uscc?.value).toBe("91440101ma59tnf34q");
    expect(kept.address).toBeNull();
    expect(kept.brands).toEqual([]);
    expect(dropped).toEqual(["phones[1]", "address", "brands[0]"]);
  });

  it("drops empty quotes and very short phone fragments", () => {
    const extraction = extractionSchema.parse({ is_relevant: true, company_name: q("某", ""), phones: [q("020", "联系电话：020-8765 4321")] });

    expect(checkQuotes(extraction, page).dropped).toEqual(["company_name", "phones[0]"]);
  });

  it("drops quotes that copy whole page sections", () => {
    const long = "批发".repeat(600);
    const extraction = extractionSchema.parse({ is_relevant: true, wholesale_signals: [q("批发", long)] });

    expect(checkQuotes(extraction, `${page}\n${long}`).dropped).toEqual(["wholesale_signals[0]"]);
  });
});

describe("operational config", () => {
  it("parses the shipped defaults", () => {
    expect(() => llmConfigSchema.parse(defaults("llm.yaml"))).not.toThrow();
    expect(budgetConfigSchema.parse(defaults("budget.yaml")).per_run.llm).toBe(3);
    expect(notifyConfigSchema.parse(defaults("notify.yaml")).channels.telegram?.enabled).toBe(true);
  });

  it("blocks activation while models lack a provider or a price", () => {
    const cfg = llmConfigSchema.parse({
      providers: { deepseek: { secret: "ds" } },
      tasks: { extract: { model: "deepseek/deepseek-chat", fallbacks: ["openai/gpt-x", "bad"], prompt: "extract@v1" } },
      pricing: { "deepseek/deepseek-chat": { input_per_mtok: 1, output_per_mtok: 2 } },
    });

    expect(llmConfigIssues(cfg)).toEqual([
      'tasks.extract: provider "openai" chưa khai báo trong providers',
      'tasks.extract: thiếu giá cho "openai/gpt-x" trong pricing',
      'tasks.extract: Model must be "provider/model": bad',
    ]);
    expect(llmConfigIssues(llmConfigSchema.parse(defaults("llm.yaml"))).length).toBeGreaterThan(0);
  });

  it("rejects plain-HTTP provider endpoints and enabled webhooks without a URL", () => {
    const provider = (api_base: string) =>
      llmConfigSchema.safeParse({ providers: { qwen: { secret: "q", api_base } }, tasks: {} }).success;
    const notify = (url: string) =>
      notifyConfigSchema.safeParse({ channels: { webhook: { enabled: true, url, hmac_secret: "h" } }, events: {} }).success;

    expect(provider("https://dashscope.example/v1")).toBe(true);
    expect(provider("http://dashscope.example/v1")).toBe(false);
    expect(notify("http://n8n:5678/webhook/x")).toBe(true);
    expect(notify("")).toBe(false);
  });

  it("splits model references whose id contains slashes", () => {
    expect(splitModel("openrouter/meta-llama/llama-3")).toEqual({ provider: "openrouter", model: "meta-llama/llama-3" });
  });
});
