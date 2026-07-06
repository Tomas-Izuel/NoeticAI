import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";

/**
 * Shared S3 client for PDF blob storage (AWS rollout — replaces local
 * filesystem storage in syllabus/storage.ts and bibliography/storage.ts).
 *
 * NOETICAI_S3_BUCKET is intentionally NOT part of apps/server/src/env.ts's
 * zod schema: env.ts is owned by the parallel Bedrock-only migration branch
 * for this rollout. Read it defensively from process.env here instead.
 * Document the required value (noeticai-docs-prod) in
 * docs/pipelines/2026-07-05-bedrock-only-migration/04-aws-rollout.md.
 *
 * Credentials: in production the EC2 instance profile (noeticai-ec2-role /
 * noeticai-server-policy) supplies credentials automatically via the AWS SDK
 * default credential provider chain — no keys needed in the environment.
 * Locally, AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (already read by
 * packages/ai/src/bedrock.ts's client) are picked up the same way.
 */

let _client: S3Client | null = null;

export function getS3Client(region?: string): S3Client {
  if (_client) return _client;
  _client = new S3Client({
    region: region ?? process.env.AWS_REGION ?? "us-east-1",
  });
  return _client;
}

export function getBucketName(): string {
  const bucket = process.env.NOETICAI_S3_BUCKET;
  if (!bucket || bucket.trim().length === 0) {
    throw new Error(
      "NOETICAI_S3_BUCKET is not set — required for PDF storage (see " +
        "docs/pipelines/2026-07-05-bedrock-only-migration/04-aws-rollout.md)",
    );
  }
  return bucket;
}

export async function putObject(opts: {
  key: string;
  body: Uint8Array;
  contentType?: string;
}): Promise<void> {
  const client = getS3Client();
  await client.send(
    new PutObjectCommand({
      Bucket: getBucketName(),
      Key: opts.key,
      Body: opts.body,
      ContentType: opts.contentType ?? "application/pdf",
    }),
  );
}

export async function getObjectBytes(key: string): Promise<Uint8Array> {
  const client = getS3Client();
  const response = await client.send(
    new GetObjectCommand({ Bucket: getBucketName(), Key: key }),
  );
  if (!response.Body) {
    throw new Error(`S3 GetObject returned no body for key=${key}`);
  }
  return response.Body.transformToByteArray();
}

export async function deleteObject(key: string): Promise<void> {
  const client = getS3Client();
  await client.send(
    new DeleteObjectCommand({ Bucket: getBucketName(), Key: key }),
  );
}
