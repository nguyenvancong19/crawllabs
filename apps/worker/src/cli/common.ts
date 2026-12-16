/** Small helpers shared by the operator CLI commands. */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

export class UsageError extends Error {}

export const out = (line = "") => process.stdout.write(`${line}\n`);

const isControl = (code: number) => (code < 0x20 && code !== 0x09 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);

/** Text from crawled pages or providers must not drive the operator's terminal (ANSI escapes). */
export const plain = (text: string | null | undefined) => Array.from(text ?? "", (ch) => (isControl(ch.codePointAt(0)!) ? "?" : ch)).join("");

/** pnpm runs scripts inside the package; paths typed by the operator are relative to where they ran make. */
export const userPath = (file: string) => resolve(process.env.INIT_CWD ?? process.cwd(), file);

/** Business data: an owner-only file, never silently overwritten. Returns the absolute path. */
export function writeOwnerOnly(file: string, data: Uint8Array, force: boolean): string {
  const path = userPath(file);
  try {
    writeFileSync(path, data, { flag: force ? "w" : "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new UsageError(`${path} đã tồn tại (thêm --force để ghi đè)`);
    throw error;
  }
  return path;
}
