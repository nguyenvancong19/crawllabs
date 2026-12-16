/**
 * Evidence upload outbox (SAD 07 §7.2). `fetch` writes files to `<spool>/<sha256>/` and records a
 * `pending` blob; `uploadSpooled` (the `upload` job) copies them to the store, skipping files that
 * already exist, deletes the spool directory and then marks the blob `uploaded`. Running it twice, or
 * after a crash half-way, is safe.
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { markBlobUploaded, type Executor } from "@sourcinghub/db";

import { EVIDENCE_FILES, evidenceFileOptions, evidenceKey, type BlobStore, type EvidenceFile } from "./store.ts";

const isEvidenceFile = (name: string): name is EvidenceFile => (EVIDENCE_FILES as readonly string[]).includes(name);

export async function spoolEvidence(spoolRoot: string, sha256: string, files: Partial<Record<EvidenceFile, Uint8Array>>): Promise<void> {
  evidenceKey(sha256, "page.html.gz"); // validates the hash before it becomes a path
  const dir = join(spoolRoot, sha256);
  await mkdir(dir, { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    if (!isEvidenceFile(name)) throw new Error(`Unknown evidence file: ${name}`);
    if (!data) continue;
    // Write-then-rename: a crash never leaves a truncated file that would be uploaded under a content-addressed key.
    const tmp = join(dir, `.${name}.tmp`);
    await writeFile(tmp, data);
    await rename(tmp, join(dir, name));
  }
}

export interface UploadResult {
  readonly uploaded: readonly EvidenceFile[];
  readonly skipped: readonly EvidenceFile[];
}

export async function uploadSpooled(db: Executor, store: BlobStore, spoolRoot: string, sha256: string): Promise<UploadResult> {
  evidenceKey(sha256, "page.html.gz");
  const dir = join(spoolRoot, sha256);
  const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [] as string[];
    throw error;
  });
  const uploaded: EvidenceFile[] = [];
  const skipped: EvidenceFile[] = [];
  for (const name of names.filter(isEvidenceFile).sort()) {
    const key = evidenceKey(sha256, name);
    if (await store.exists(key)) {
      skipped.push(name);
      continue;
    }
    await store.put(key, await readFile(join(dir, name)), evidenceFileOptions(name));
    uploaded.push(name);
  }
  // Clear the spool first: a crash before marking leaves `pending`, and the retry finds nothing left to
  // upload (everything is in the store) and marks it. The other order would orphan the spool directory.
  await rm(dir, { recursive: true, force: true });
  await markBlobUploaded(db, sha256);
  return { uploaded, skipped };
}
