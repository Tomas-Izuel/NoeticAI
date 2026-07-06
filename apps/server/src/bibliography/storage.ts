import { randomUUID } from "node:crypto";
import { putObject, getObjectBytes, deleteObject } from "../storage/s3-client";

// AWS rollout: source PDFs live in S3 (bucket noeticai-docs-prod) under the
// "sources/" prefix, replacing the earlier local-filesystem implementation.
// See docs/pipelines/2026-07-05-bedrock-only-migration/04-aws-rollout.md.
const KEY_PREFIX = "sources/";

export interface StoredFile {
  /** S3 object key (e.g. "sources/<uuid>-<name>.pdf"). Persisted as
   *  sources.source_path — kept as `relativePath` to avoid churn at the
   *  (unchanged) router.ts call site. */
  relativePath: string;
  filename: string;
  bytes: number;
}

/**
 * Sanitize a user-supplied filename for safe storage.
 * - Strips any path separators (prevents directory traversal / key injection).
 * - Replaces non-alphanumeric characters (except hyphens/underscores) with
 *   hyphens so the result is a valid, readable slug.
 * - Always appends .pdf to enforce the extension.
 * - Caps at 64 characters before the extension.
 */
function safeFilename(original: string): string {
  const base = original
    .replace(/[/\\]/g, "-")
    .replace(/\.pdf$/i, "")
    .trim();

  const slugged = base
    .replace(/[^a-zA-Z0-9\-_À-ɏ]/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  return (slugged.length > 0 ? slugged : "source") + ".pdf";
}

/**
 * Upload a source PDF to S3 and return key info.
 *
 * The stored filename is:
 *   `<randomUUID>-<sanitized-original-name>`
 *
 * relativePath is the S3 object key, e.g. "sources/<uuid>-<name>.pdf". It is
 * persisted verbatim in sources.source_path and later passed to
 * readSourcePdf() / deleteSourcePdf().
 */
export async function storeSourcePdf(opts: {
  bytes: Uint8Array;
  originalFilename: string;
}): Promise<StoredFile> {
  const safe = safeFilename(opts.originalFilename);
  const filename = `${randomUUID()}-${safe}`;
  const key = `${KEY_PREFIX}${filename}`;

  await putObject({ key, body: opts.bytes, contentType: "application/pdf" });

  return {
    relativePath: key,
    filename,
    bytes: opts.bytes.length,
  };
}

/**
 * Fetch a previously stored source PDF's bytes from S3 by key
 * (sources.source_path). Replaces the old resolveSourcePath + readFile call
 * site in bibliography/job.ts.
 */
export async function readSourcePdf(key: string): Promise<Uint8Array> {
  return getObjectBytes(key);
}

/**
 * Delete a source PDF from S3 by key. Replaces the old resolveSourcePath +
 * unlink call site in bibliography/router.ts. This function does NOT swallow
 * errors — callers that want best-effort cleanup semantics (as the DELETE
 * /api/sources/:id route does) should wrap the call in try/catch themselves,
 * same as the prior unlink() call site did.
 */
export async function deleteSourcePdf(key: string): Promise<void> {
  await deleteObject(key);
}
