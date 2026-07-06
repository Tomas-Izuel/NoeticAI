/**
 * Unit tests for syllabus/storage.ts (AWS rollout — S3-backed PDF storage).
 *
 * The underlying S3 client is mocked at the module level (../storage/s3-client)
 * so no real network/AWS calls happen. Verifies:
 *   - storeSyllabusPdf uploads under the "syllabuses/" prefix, sanitizes the
 *     filename, and returns a StoredFile whose relativePath is the S3 key.
 *   - readSyllabusPdf fetches the object by key.
 */
import { describe, test, expect, mock, beforeEach } from "bun:test";

const putObject = mock(async (_opts: { key: string; body: Uint8Array; contentType?: string }) => {});
const getObjectBytes = mock(async (_key: string) => new Uint8Array([1, 2, 3]));

mock.module("../storage/s3-client", () => ({
  putObject,
  getObjectBytes,
}));

const { storeSyllabusPdf, readSyllabusPdf } = await import("./storage");

beforeEach(() => {
  putObject.mockClear();
  getObjectBytes.mockClear();
});

describe("storeSyllabusPdf", () => {
  test("uploads under the syllabuses/ prefix with a .pdf key", async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const stored = await storeSyllabusPdf({ bytes, originalFilename: "Intro to Philosophy.pdf" });

    expect(putObject).toHaveBeenCalledTimes(1);
    const call = putObject.mock.calls[0]![0];
    expect(call.key.startsWith("syllabuses/")).toBe(true);
    expect(call.key.endsWith(".pdf")).toBe(true);
    expect(call.body).toBe(bytes);

    expect(stored.relativePath).toBe(call.key);
    expect(stored.filename).toBe(call.key.replace("syllabuses/", ""));
    expect(stored.bytes).toBe(bytes.length);
  });

  test("sanitizes a malicious filename (path traversal)", async () => {
    const bytes = new Uint8Array([1]);
    const stored = await storeSyllabusPdf({ bytes, originalFilename: "../../etc/passwd.pdf" });
    expect(stored.filename).not.toContain("/");
    expect(stored.filename).not.toContain("..");
  });

  test("always appends .pdf even if the original name has no extension", async () => {
    const stored = await storeSyllabusPdf({ bytes: new Uint8Array([1]), originalFilename: "no-extension" });
    expect(stored.filename.endsWith(".pdf")).toBe(true);
  });
});

describe("readSyllabusPdf", () => {
  test("fetches the object by key from S3", async () => {
    const result = await readSyllabusPdf("syllabuses/abc-test.pdf");
    expect(getObjectBytes).toHaveBeenCalledWith("syllabuses/abc-test.pdf");
    expect(result).toEqual(new Uint8Array([1, 2, 3]));
  });
});
