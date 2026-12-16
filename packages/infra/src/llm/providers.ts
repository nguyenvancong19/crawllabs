/**
 * `provider/model` → an AI SDK language model. Known providers use their native packages; any other
 * provider with an `api_base` (Qwen, OpenRouter, a self-hosted gateway…) goes through the
 * OpenAI-compatible adapter. API keys come from the encrypted secret store, never from config.
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { splitModel, type LlmConfig } from "@sourcinghub/core";
import type { LanguageModel } from "ai";

export interface SecretSource {
  require(name: string): Promise<string>;
}

export type ModelResolver = (modelRef: string) => Promise<LanguageModel>;

export function createModelResolver(llm: LlmConfig, secrets: SecretSource): ModelResolver {
  return async (modelRef) => {
    const { provider, model } = splitModel(modelRef);
    const cfg = llm.providers[provider];
    if (!cfg) throw new Error(`Provider "${provider}" is not configured in llm.yaml`);
    const apiKey = await secrets.require(cfg.secret);
    const baseURL = cfg.api_base ?? undefined;
    switch (provider) {
      case "openai":
        return createOpenAI({ apiKey, baseURL })(model);
      case "anthropic":
        return createAnthropic({ apiKey, baseURL })(model);
      case "gemini":
        return createGoogleGenerativeAI({ apiKey, baseURL })(model);
      case "deepseek":
        return createDeepSeek({ apiKey, baseURL })(model);
      default:
        if (!baseURL) throw new Error(`Provider "${provider}" needs api_base (OpenAI-compatible endpoint)`);
        return createOpenAICompatible({ name: provider, apiKey, baseURL, supportsStructuredOutputs: cfg.structured === "strict" }).chatModel(
          model,
        );
    }
  };
}
