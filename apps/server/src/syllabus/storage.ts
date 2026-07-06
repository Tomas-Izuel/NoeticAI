import { randomUUID } from "node:crypto";
import { putObject, getObjectBytes } from "../storage/s3-client";

// AWS rollout: syllabus PDFs live in S3 (bucket noeticai-docs-prod) under the
// "syllabuses/" prefix, replacing the earlier local-filesystem implementation.
// See docs/pipelines/2026-07-05-bedrock-only-migration/04-aws-rollout.md.
const KEY_PREFIX = "syllabuses/";

export interface StoredFile {
  /** S3 object key (e.g. "syllabuses/<uuid>-<name>.pdf"). Persisted as
   *  syllabuses.source_path — kept as `relativePath` to avoid churn at the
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
  // Drop path components a malicious client might include.
  const base = original
    .replace(/[/\\]/g, "-")
    .replace(/\.pdf$/i, "")
    .trim();

  // Slug-ify: keep letters, digits, hyphens, underscores.
  const slugged = base
    .replace(/[^a-zA-Z0-9\-_À-ɏ]/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  return (slugged.length > 0 ? slugged : "syllabus") + ".pdf";
}

/**
 * Upload a syllabus PDF to S3 and return key info.
 *
 * The stored filename is:
 *   `<randomUUID>-<sanitized-original-name>`
 *
 * relativePath is the S3 object key, e.g. "syllabuses/<uuid>-<name>.pdf".
 * It is persisted verbatim in syllabuses.source_path and later passed to
 * readSyllabusPdf() to fetch the bytes back.
 */
export async function storeSyllabusPdf(opts: {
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
 * Fetch a previously stored syllabus PDF's bytes from S3 by key
 * (syllabuses.source_path). Replaces the old readFile(absolutePath) call
 * site in syllabus/job.ts.
 */
export async function readSyllabusPdf(key: string): Promise<Uint8Array> {
  return getObjectBytes(key);
}
