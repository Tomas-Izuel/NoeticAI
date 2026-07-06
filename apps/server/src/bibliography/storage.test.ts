/**
 * Unit tests for bibliography/storage.ts (AWS rollout — S3-backed PDF storage).
 *
 * The underlying S3 client is mocked at the module level (../storage/s3-client)
 * so no real network/AWS calls happen. Verifies:
 *   - storeSourcePdf uploads under the "sources/" prefix.
 *   - readSourcePdf fetches the object by key.
 *   - deleteSourcePdf removes the object by key (replaces the old unlink()
 *     call site in bibliography/router.ts).
 */
import { describe, test, expect, mock, beforeEach } from "bun:test";

const putObject = mock(async (_opts: { key: string; body: Uint8Array; contentType?: string }) => {});
const getObjectBytes = mock(async (_key: string) => new Uint8Array([4, 5, 6]));
const deleteObjectMock = mock(async (_key: string) => {});

mock.module("../storage/s3-client", () => ({
  putObject,
  getObjectBytes,
  deleteObject: deleteObjectMock,
}));

const { storeSourcePdf, readSourcePdf, deleteSourcePdf } = await import("./storage");

beforeEach(() => {
  putObject.mockClear();
  getObjectBytes.mockClear();
  deleteObjectMock.mockClear();
});

describe("storeSourcePdf", () => {
  test("uploads under the sources/ prefix with a .pdf key", async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const stored = await storeSourcePdf({ bytes, originalFilename: "Kant - Critique.pdf" });

    expect(putObject).toHaveBeenCalledTimes(1);
    const call = putObject.mock.calls[0]![0];
    expect(call.key.startsWith("sources/")).toBe(true);
    expect(call.key.endsWith(".pdf")).toBe(true);

    expect(stored.relativePath).toBe(call.key);
    expect(stored.bytes).toBe(bytes.length);
  });
});

describe("readSourcePdf", () => {
  test("fetches the object by key from S3", async () => {
    const result = await readSourcePdf("sources/abc-test.pdf");
    expect(getObjectBytes).toHaveBeenCalledWith("sources/abc-test.pdf");
    expect(result).toEqual(new Uint8Array([4, 5, 6]));
  });
});

describe("deleteSourcePdf", () => {
  test("deletes the object by key from S3", async () => {
    await deleteSourcePdf("sources/abc-test.pdf");
    expect(deleteObjectMock).toHaveBeenCalledWith("sources/abc-test.pdf");
  });

  test("propagates errors — best-effort swallowing is the caller's job (router.ts), matching the prior unlink() try/catch", async () => {
    deleteObjectMock.mockImplementationOnce(async () => {
      throw new Error("NoSuchKey");
    });
    await expect(deleteSourcePdf("sources/missing.pdf")).rejects.toThrow("NoSuchKey");
  });
});
