// Backend-pluggable blob storage for bawthub uploads (TASK-266).
//
// Mirrors the llm-bawt BlobBackend abstraction: an env-selected backend
// (filesystem default, S3-compatible Garage when STORAGE_BACKEND=s3) sits
// behind the same interface so the upload pipeline and serve route stay
// backend-agnostic. Object keys are forward-slash relative paths
// identical to today's on-disk layout:
//
//   originals/<aa>/<bb>/<sha><ext>
//   derived/thumb_256/<aa>/<bb>/<sha>.jpg
//   derived/preview_1024/<aa>/<bb>/<sha>.jpg
//
// In S3 mode the keys are prepended with `blobs/` so MediaStore (llm-bawt)
// and bawthub uploads can share one bucket per app without collisions —
// see the TASK-266 spec for the cross-repo key-namespace table.
//
// Error mapping:
//   BlobNotFoundError          -> route handlers map to HTTP 404
//   BlobBackendUnavailableError-> route handlers map to HTTP 503

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  type GetObjectCommandOutput,
  type S3ServiceException,
} from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  ConnectionUnavailable,
  noteLegacyEnv,
  requireField,
  resolveConnection,
  type ConnectionClient,
} from "../../server/lib/connections";

// -----------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------

/** Thrown when the requested key has no corresponding object. Maps to 404. */
export class BlobNotFoundError extends Error {
  constructor(key: string) {
    super(`blob not found: ${key}`);
    this.name = "BlobNotFoundError";
  }
}

/** Thrown when the backend can't be reached (network / 5xx). Maps to 503. */
export class BlobBackendUnavailableError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "BlobBackendUnavailableError";
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

// -----------------------------------------------------------------------
// Common shape
// -----------------------------------------------------------------------

export interface BlobObject {
  body: Buffer;
  contentType?: string;
  contentLength?: number;
}

/**
 * Minimal interface every backend exposes. Reads return the full body as a
 * Buffer — bawthub uploads are images at most ~10 MB, so a one-shot read
 * is simpler than streaming and the route handler hands the Buffer
 * straight to `Response`.
 */
export interface BlobStorage {
  /** Idempotent for content-addressed keys. */
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Throws {@link BlobNotFoundError} if the key is missing. */
  get(key: string): Promise<BlobObject>;
  /** Idempotent: missing keys are not an error. */
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

// -----------------------------------------------------------------------
// Filesystem backend
// -----------------------------------------------------------------------

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function mimeFromKey(key: string): string {
  const idx = key.lastIndexOf(".");
  if (idx === -1) return "application/octet-stream";
  return MIME_BY_EXT[key.slice(idx).toLowerCase()] || "application/octet-stream";
}

function assertSafeKey(key: string): void {
  if (!key) throw new Error("blob key must be non-empty");
  if (key.startsWith("/") || key.startsWith("\\")) {
    throw new Error(`blob key must be relative: ${key}`);
  }
  // Normalise to forward slashes for the segment check.
  const parts = key.replace(/\\/g, "/").split("/");
  if (parts.some((p) => p === "..")) {
    throw new Error(`blob key may not contain '..': ${key}`);
  }
}

let fsTmpCounter = 0;

export class FsBlobStorage implements BlobStorage {
  /** Root the keys join under. Must be absolute. */
  constructor(private readonly root: string) {
    this.root = resolve(root);
  }

  private path(key: string): string {
    assertSafeKey(key);
    return join(this.root, key);
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    void contentType; // Filesystem content types are inferred from the key on read.
    const filePath = this.path(key);
    // Idempotent for CAS keys — skip the write if a complete file is already
    // there. The caller guarantees identical bytes (sha-named), so a size
    // mismatch means an earlier write was truncated and must be repaired.
    try {
      if ((await stat(filePath)).size === body.length) return;
    } catch {
      // miss — fall through to write
    }
    await mkdir(dirname(filePath), { recursive: true });
    // Write to a temp file and rename so a crash/ENOSPC never leaves a
    // short file at the final key.
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${++fsTmpCounter}`;
    try {
      await writeFile(tmpPath, body);
      await rename(tmpPath, filePath);
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  async get(key: string): Promise<BlobObject> {
    const filePath = this.path(key);
    let buf: Buffer;
    try {
      buf = await readFile(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new BlobNotFoundError(key);
      }
      throw err;
    }
    return {
      body: buf,
      contentType: mimeFromKey(key),
      contentLength: buf.length,
    };
  }

  async delete(key: string): Promise<void> {
    const filePath = this.path(key);
    try {
      await unlink(filePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return; // idempotent
      throw err;
    }
    // Best-effort cleanup of empty shard parents (mirrors llm-bawt's
    // MediaStore.delete cleanup). Stop as soon as we hit a non-empty dir
    // or the root.
    let parent = dirname(filePath);
    while (parent !== this.root && parent.startsWith(this.root)) {
      try {
        await rm(parent, { recursive: false }); // fails if non-empty -> break
        parent = dirname(parent);
      } catch {
        break;
      }
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.path(key));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw err;
    }
  }
}

// -----------------------------------------------------------------------
// S3 backend
// -----------------------------------------------------------------------

export interface S3StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** Forward-slash-terminated subsystem prefix, e.g. `blobs/`. */
type KeyPrefix = string;

/** S3 backend driving Garage with path-style addressing. */
export class S3BlobStorage implements BlobStorage {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly keyPrefix: KeyPrefix;

  constructor(cfg: S3StorageConfig, keyPrefix: KeyPrefix = "") {
    this.bucket = cfg.bucket;
    this.keyPrefix = keyPrefix && !keyPrefix.endsWith("/")
      ? `${keyPrefix}/`
      : keyPrefix;
    // SDK client constructor performs no network I/O — connections are
    // opened lazily on the first command. The app boots fine with Garage
    // down; failed commands surface as service exceptions per-call.
    this.client = new S3Client({
      endpoint: cfg.endpoint,
      region: cfg.region,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
      forcePathStyle: true, // Garage rejects virtual-host style.
    });
  }

  private fullKey(key: string): string {
    assertSafeKey(key);
    return `${this.keyPrefix}${key}`;
  }

  private isNotFound(err: unknown): boolean {
    if (!err || typeof err !== "object") return false;
    const e = err as S3ServiceException & { $metadata?: { httpStatusCode?: number } };
    if (e.name === "NoSuchKey" || e.name === "NotFound") return true;
    if (e.$metadata?.httpStatusCode === 404) return true;
    return false;
  }

  private wrapUnavailable(op: string, key: string, err: unknown): never {
    if (err instanceof BlobNotFoundError) throw err;
    throw new BlobBackendUnavailableError(
      `S3 ${op} ${key} failed: ${(err as Error)?.message ?? String(err)}`,
      err,
    );
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: this.fullKey(key),
          Body: body,
          ContentType: contentType,
        }),
      );
    } catch (err) {
      this.wrapUnavailable("PUT", key, err);
    }
  }

  async get(key: string): Promise<BlobObject> {
    let resp: GetObjectCommandOutput;
    try {
      resp = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: this.fullKey(key) }),
      );
    } catch (err) {
      if (this.isNotFound(err)) throw new BlobNotFoundError(key);
      this.wrapUnavailable("GET", key, err);
    }
    // resp.Body in Node 18+ is a Readable. The SDK's transform helper
    // collapses it to a Uint8Array which we wrap as Buffer.
    if (!resp.Body) throw new BlobBackendUnavailableError(`S3 GET ${key} returned empty body`);
    const bytes = await resp.Body.transformToByteArray();
    const buf = Buffer.from(bytes);
    return {
      body: buf,
      contentType: resp.ContentType ?? mimeFromKey(key),
      contentLength: resp.ContentLength ?? buf.length,
    };
  }

  async delete(key: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: this.fullKey(key),
        }),
      );
    } catch (err) {
      if (this.isNotFound(err)) return; // idempotent
      this.wrapUnavailable("DELETE", key, err);
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: this.fullKey(key),
        }),
      );
      return true;
    } catch (err) {
      if (this.isNotFound(err)) return false;
      this.wrapUnavailable("HEAD", key, err);
    }
  }
}

// -----------------------------------------------------------------------
// Fallback wrapper — S3 primary, FS read-fallback during cutover
// -----------------------------------------------------------------------

export class FallbackReadBlobStorage implements BlobStorage {
  constructor(
    private readonly primary: BlobStorage,
    private readonly fsFallback: BlobStorage,
  ) {}

  put(key: string, body: Buffer, contentType: string): Promise<void> {
    return this.primary.put(key, body, contentType);
  }

  async get(key: string): Promise<BlobObject> {
    try {
      return await this.primary.get(key);
    } catch (err) {
      if (err instanceof BlobNotFoundError) {
        return this.fsFallback.get(key);
      }
      throw err;
    }
  }

  delete(key: string): Promise<void> {
    // Single-side delete: we're cutting over to S3.
    return this.primary.delete(key);
  }

  async exists(key: string): Promise<boolean> {
    if (await this.primary.exists(key)) return true;
    return this.fsFallback.exists(key);
  }
}

// -----------------------------------------------------------------------
// Env-driven factory
// -----------------------------------------------------------------------

export type StorageBackendKind = "fs" | "s3";

function envTruthy(v: string | undefined): boolean {
  if (!v) return false;
  return ["1", "true", "yes", "on"].includes(v.trim().toLowerCase());
}

const S3_ENV_NAMES = [
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
];

/**
 * Build an {@link S3StorageConfig} from env, or return null if anything
 * required is missing. Callers can treat null as "S3 not configured"
 * (matches the llm-bawt `s3_config_from_env()` semantics). Deprecated
 * (TASK-1476): only used when llm-bawt has no object-store connection.
 */
export function s3ConfigFromEnv(): S3StorageConfig | null {
  const endpoint = process.env.S3_ENDPOINT;
  const region = process.env.S3_REGION;
  const bucket = process.env.S3_BUCKET;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
  if (!endpoint || !region || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }
  return { endpoint, region, bucket, accessKeyId, secretAccessKey };
}

const OBJECT_STORE = "integration/object-store" as const;

/**
 * The S3 config (TASK-1476): llm-bawt's `integration/object-store`
 * connection, or, only when llm-bawt has none configured, the deprecated
 * S3_* env vars. A connection that exists but is unusable throws
 * ConnectionUnavailable and never falls back to env.
 */
export async function resolveS3Config(
  client?: ConnectionClient,
): Promise<S3StorageConfig | null> {
  return resolveConnection<S3StorageConfig>(OBJECT_STORE, {
    client,
    fromConnection: (conn) => ({
      endpoint: requireField(OBJECT_STORE, conn, "meta", "endpoint"),
      region: requireField(OBJECT_STORE, conn, "meta", "region"),
      bucket: requireField(OBJECT_STORE, conn, "meta", "bucket"),
      accessKeyId: requireField(OBJECT_STORE, conn, "secret", "access_key_id"),
      secretAccessKey: requireField(OBJECT_STORE, conn, "secret", "secret_access_key"),
    }),
    fromEnv: () => {
      noteLegacyEnv(OBJECT_STORE, S3_ENV_NAMES);
      return s3ConfigFromEnv();
    },
  });
}

/**
 * Build the storage backend bawthub should use for the upload pipeline.
 *
 * - `STORAGE_BACKEND=fs` (default): on-disk under `storage/blobs` (or
 *   `BAWTHUB_STORAGE_ROOT` if set).
 * - `STORAGE_BACKEND=s3`: Garage, with key prefix `blobs/` so the bucket
 *   layout matches the rclone'd state. Combine with `S3_FALLBACK_FS=true`
 *   during cutover to allow reads to fall through to the FS root. The
 *   credentials come from {@link resolveS3Config}; a connection that
 *   cannot be read right now surfaces as BlobBackendUnavailableError (503).
 *
 * The instance is reused until the resolved config changes, so a rotated
 * connection takes effect within the connection cache window.
 */
let _instance: { fingerprint: string; storage: BlobStorage } | null = null;

function fingerprint(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function remember(fp: string, build: () => BlobStorage): BlobStorage {
  if (_instance?.fingerprint !== fp) _instance = { fingerprint: fp, storage: build() };
  return _instance.storage;
}

export async function getStorage(
  resolveS3: () => Promise<S3StorageConfig | null> = resolveS3Config,
): Promise<BlobStorage> {
  const root =
    process.env.BAWTHUB_STORAGE_ROOT ?? join(process.cwd(), "storage", "blobs");
  const backend = (
    process.env.STORAGE_BACKEND || "fs"
  ).trim().toLowerCase() as StorageBackendKind;

  if (backend === "fs") {
    return remember(fingerprint(["fs", root]), () => new FsBlobStorage(root));
  }

  if (backend === "s3") {
    let cfg: S3StorageConfig | null;
    try {
      cfg = await resolveS3();
    } catch (err) {
      if (err instanceof ConnectionUnavailable) {
        throw new BlobBackendUnavailableError(err.message, err);
      }
      throw err;
    }
    if (!cfg) {
      throw new Error(
        "STORAGE_BACKEND=s3 but no object-store connection in llm-bawt and S3_{ENDPOINT,REGION,BUCKET,ACCESS_KEY_ID,SECRET_ACCESS_KEY} not all set",
      );
    }
    const fallback = envTruthy(process.env.S3_FALLBACK_FS);
    // Per the cross-repo spec, both subsystems share one bucket
    // (bawthub-uploads) with `blobs/` prefix so it can sit alongside
    // anything else we add later.
    return remember(fingerprint(["s3", root, fallback, cfg]), () => {
      const primary = new S3BlobStorage(cfg, "blobs/");
      return fallback
        ? new FallbackReadBlobStorage(primary, new FsBlobStorage(root))
        : primary;
    });
  }

  throw new Error(`Unknown STORAGE_BACKEND value: ${backend!}`);
}

/** Test hook — drop the singleton so a new env can be applied. */
export function resetStorage(): void {
  _instance = null;
}

// -----------------------------------------------------------------------
// Key builders — kept here so route + lib stay aligned on the layout
// -----------------------------------------------------------------------

export function originalKey(sha256: string, ext: string): string {
  // Defensive sha sanity — callers always pass a hex digest but this
  // guards against an accidental ".." injection if someone passes a
  // filename by mistake.
  assertHexSha(sha256);
  return `originals/${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}${ext}`;
}

export function derivedKey(
  variant: "thumb_256" | "preview_1024",
  sha256: string,
  ext: string,
): string {
  assertHexSha(sha256);
  return `derived/${variant}/${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}${ext}`;
}

function assertHexSha(sha256: string): void {
  if (!/^[0-9a-f]{64}$/i.test(sha256)) {
    throw new Error(`expected 64-char hex sha256, got: ${sha256}`);
  }
}

/** Identity helper used by tests; not exported from package barrel. */
export function shaHex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}
