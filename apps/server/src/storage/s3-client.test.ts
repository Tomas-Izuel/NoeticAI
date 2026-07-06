/**
 * Unit tests for the shared S3 client helper (AWS rollout — PDF storage swap).
 *
 * Strategy: mock @aws-sdk/client-s3 so no real network calls are made. We
 * capture the last command sent to inspect Bucket/Key/Body and assert
 * getBucketName() reads NOETICAI_S3_BUCKET defensively (env.ts is not
 * touched by this rollout — see docs/pipelines/2026-07-05-bedrock-only-migration/04-aws-rollout.md).
 */
import { describe, test, expect, mock, beforeEach, afterEach } from "bun:test";

// ---------------------------------------------------------------------------
// Capture the last command sent to the fake S3Client.
// ---------------------------------------------------------------------------

let lastCommand: { name: string; input: Record<string, unknown> } | null = null;
let sendImpl: (name: string, input: Record<string, unknown>) => unknown = () => ({});

mock.module("@aws-sdk/client-s3", () => {
  class FakeCommand {
    name: string;
    input: Record<string, unknown>;
    constructor(name: string, input: Record<string, unknown>) {
      this.name = name;
      this.input = input;
    }
  }
  class FakePutObjectCommand extends FakeCommand {
    constructor(input: Record<string, unknown>) {
      super("PutObjectCommand", input);
    }
  }
  class FakeGetObjectCommand extends FakeCommand {
    constructor(input: Record<string, unknown>) {
      super("GetObjectCommand", input);
    }
  }
  class FakeDeleteObjectCommand extends FakeCommand {
    constructor(input: Record<string, unknown>) {
      super("DeleteObjectCommand", input);
    }
  }
  class FakeS3Client {
    async send(cmd: FakeCommand) {
      lastCommand = { name: cmd.name, input: cmd.input };
      return sendImpl(cmd.name, cmd.input);
    }
  }
  return {
    S3Client: FakeS3Client,
    PutObjectCommand: FakePutObjectCommand,
    GetObjectCommand: FakeGetObjectCommand,
    DeleteObjectCommand: FakeDeleteObjectCommand,
  };
});

const { getBucketName, putObject, getObjectBytes, deleteObject } = await import("./s3-client");

const ORIGINAL_BUCKET = process.env.NOETICAI_S3_BUCKET;

beforeEach(() => {
  lastCommand = null;
  sendImpl = () => ({});
});

afterEach(() => {
  if (ORIGINAL_BUCKET === undefined) delete process.env.NOETICAI_S3_BUCKET;
  else process.env.NOETICAI_S3_BUCKET = ORIGINAL_BUCKET;
});

describe("getBucketName", () => {
  test("throws when NOETICAI_S3_BUCKET is unset", () => {
    delete process.env.NOETICAI_S3_BUCKET;
    expect(() => getBucketName()).toThrow(/NOETICAI_S3_BUCKET/);
  });

  test("returns the configured bucket name", () => {
    process.env.NOETICAI_S3_BUCKET = "noeticai-docs-prod";
    expect(getBucketName()).toBe("noeticai-docs-prod");
  });
});

describe("putObject", () => {
  test("sends a PutObjectCommand with the bucket, key, body and content type", async () => {
    process.env.NOETICAI_S3_BUCKET = "noeticai-docs-prod";
    const bytes = new Uint8Array([1, 2, 3]);
    await putObject({ key: "syllabuses/abc.pdf", body: bytes });

    expect(lastCommand?.name).toBe("PutObjectCommand");
    expect(lastCommand?.input["Bucket"]).toBe("noeticai-docs-prod");
    expect(lastCommand?.input["Key"]).toBe("syllabuses/abc.pdf");
    expect(lastCommand?.input["Body"]).toBe(bytes);
    expect(lastCommand?.input["ContentType"]).toBe("application/pdf");
  });

  test("honors an explicit contentType override", async () => {
    process.env.NOETICAI_S3_BUCKET = "noeticai-docs-prod";
    await putObject({ key: "sources/x.pdf", body: new Uint8Array(), contentType: "text/plain" });
    expect(lastCommand?.input["ContentType"]).toBe("text/plain");
  });
});

describe("getObjectBytes", () => {
  test("sends a GetObjectCommand and returns the body bytes", async () => {
    process.env.NOETICAI_S3_BUCKET = "noeticai-docs-prod";
    const expected = new Uint8Array([9, 8, 7]);
    sendImpl = () => ({
      Body: { transformToByteArray: async () => expected },
    });

    const result = await getObjectBytes("syllabuses/abc.pdf");

    expect(lastCommand?.name).toBe("GetObjectCommand");
    expect(lastCommand?.input["Bucket"]).toBe("noeticai-docs-prod");
    expect(lastCommand?.input["Key"]).toBe("syllabuses/abc.pdf");
    expect(result).toBe(expected);
  });

  test("throws a clear error when the response has no body", async () => {
    process.env.NOETICAI_S3_BUCKET = "noeticai-docs-prod";
    sendImpl = () => ({});
    await expect(getObjectBytes("missing-key.pdf")).rejects.toThrow(/no body/i);
  });
});

describe("deleteObject", () => {
  test("sends a DeleteObjectCommand for the given key", async () => {
    process.env.NOETICAI_S3_BUCKET = "noeticai-docs-prod";
    await deleteObject("sources/x.pdf");
    expect(lastCommand?.name).toBe("DeleteObjectCommand");
    expect(lastCommand?.input["Bucket"]).toBe("noeticai-docs-prod");
    expect(lastCommand?.input["Key"]).toBe("sources/x.pdf");
  });
});
