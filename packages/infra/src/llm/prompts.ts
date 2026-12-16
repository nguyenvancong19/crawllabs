/** Versioned prompts in the repo: `<task>@<version>.md`. Changing a prompt means a new version (cache key). */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const PROMPT_REF = /^[a-z_]+@v\d+$/;
export const PROMPTS_DIR = fileURLToPath(new URL("./prompts/", import.meta.url));

export interface PromptStore {
  load(ref: string): Promise<string>;
}

export function filePromptStore(dir: string = PROMPTS_DIR): PromptStore {
  const cache = new Map<string, Promise<string>>();
  return {
    load(ref) {
      if (!PROMPT_REF.test(ref)) return Promise.reject(new Error(`Invalid prompt reference: ${ref}`));
      let prompt = cache.get(ref);
      if (!prompt) {
        prompt = readFile(`${dir}/${ref}.md`, "utf8").then((text) => text.trim());
        prompt.catch(() => cache.delete(ref));
        cache.set(ref, prompt);
      }
      return prompt;
    },
  };
}
