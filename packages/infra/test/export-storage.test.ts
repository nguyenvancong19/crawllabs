import { afterEach, describe, expect, it, vi } from "vitest";
import { S3Client, S3ServiceException, PutObjectCommand, HeadBucketCommand, CreateBucketCommand } from "@aws-sdk/client-s3";
import { S3BlobStore } from "../src/blob/s3.ts";

afterEach(() => vi.restoreAllMocks());
const settings = { endpoint: "http://127.0.0.1:59000", region: "auto", bucket: "sourcing", accessKeyId: "test", secretAccessKey: "test", forcePathStyle: true };
const error = (name: string, status: number) => new S3ServiceException({ name, $fault: "client", $metadata: { httpStatusCode: status }, message: name });

describe("fresh export storage", () => {
  it("creates a missing configured bucket and retries the identical export upload once", async () => {
    let uploads = 0;
    const commands: unknown[] = [];
    vi.spyOn(S3Client.prototype, "send").mockImplementation((async (command: unknown) => {
      commands.push(command);
      if (command instanceof PutObjectCommand && ++uploads === 1) throw error("NoSuchBucket", 404);
      if (command instanceof HeadBucketCommand) throw error("NotFound", 404);
      return {};
    }) as never);
    const store = new S3BlobStore(settings);
    try {
      await store.put("exports/test.xlsx", Buffer.from("xlsx"), { contentType: "application/octet-stream" });
      expect(commands.map(command => (command as object).constructor.name)).toEqual(["PutObjectCommand", "HeadBucketCommand", "CreateBucketCommand", "PutObjectCommand"]);
      expect(commands[0]).toBe(commands[3]);
      expect(commands.some(command => command instanceof CreateBucketCommand)).toBe(true);
    } finally { store.destroy(); }
  });
  it("keeps permission failures visible instead of attempting to create a different bucket", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockRejectedValue(error("AccessDenied", 403));
    const store = new S3BlobStore(settings);
    try {
      await expect(store.put("exports/test.xlsx", Buffer.from("xlsx"), { contentType: "application/octet-stream" })).rejects.toThrow("AccessDenied");
      expect(send).toHaveBeenCalledTimes(1);
    } finally { store.destroy(); }
  });
});
