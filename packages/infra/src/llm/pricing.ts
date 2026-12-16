/** Cost estimates and charges from `llm.yaml` `pricing` (USD per million tokens; ADR 0013). */
import type { LlmConfig, ModelPrice } from "@sourcinghub/core";

export { estimateTokens } from "@sourcinghub/core";

export function priceOf(llm: LlmConfig, modelRef: string): ModelPrice {
  const price = llm.pricing[modelRef];
  if (!price) throw new Error(`No price for "${modelRef}" in llm.yaml pricing`);
  return price;
}

export function costUsd(price: ModelPrice, tokensIn: number, tokensOut: number): number {
  return (tokensIn * price.input_per_mtok + tokensOut * price.output_per_mtok) / 1_000_000;
}
