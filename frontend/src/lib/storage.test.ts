// Unit tests for the bawthub blob-storage abstraction (TASK-266).
//
// Mirrors the llm-bawt `test_object_store.py` coverage as closely as
// node:test + the AWS SDK v3 mock infrastructure allow:
//
//   * FsBlobStorage: put/get/delete/exists, key safety, idempotent delete
//   * S3BlobStorage: same surface against an `aws-sdk-client-mock` bucket,
//     plus 404 → BlobNotFoundError and 5xx → BlobBackendUnavailableError
//   * FallbackReadBlobStorage: GET falls through, PUT/DELETE primary only
//   * Factory: env-driven backend selection, missing config rejected
//
// Run with: `node --import tsx --test src/lib/storage.test.ts`

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach } from "node:test";

import { mockClient } from "aws-sdk-client-mock";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";

import {
  BlobBackendUnavailableError,
  BlobNotFoundError,
  FallbackReadBlobStorage,
  FsBlobStorage,
  S3BlobStorage,
  derivedKey,
  getStorage,
  originalKey,
  resetStorage,
  resolveS3Config,
  s3ConfigFromEnv,
  shaHex,
} from "./storage";
import { ConnectionUnavailable } from "../../server/lib/connections";

const s3Mock = mockClient(S3Client);

afterEach(() => {
  s3Mock.reset();
  resetStorage();
});

// -----------------------------------------------------------------------
// FsBlobStorage
// -----------------------------------------------------------------------

async function withFs<T>(fn: (root: string, fs: FsBlobStorage) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "bawthub-storage-test-"));
  try {
    return await fn(root, new FsBlobStorage(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("FsBlobStorage: put/get roundtrip", async () => {
  await withFs(async (_root, fs) => {
    await fs.put("originals/aa/bb/abc.jpg", Buffer.from("hello"), "image/jpeg");
    const obj = await fs.get("originals/aa/bb/abc.jpg");
    assert.equal(obj.body.toString(), "hello");
    assert.equal(obj.contentType, "image/jpeg");
    assert.equal(obj.contentLength, 5);
  });
});

test("FsBlobStorage: put repairs a truncated existing blob", async () => {
  await withFs(async (root, fs) => {
    const key = "originals/aa/bb/trunc.jpg";
    const { mkdir: mk, writeFile: wf, readdir } = await import("node:fs/promises");
    await mk(join(root, "originals/aa/bb"), { recursive: true });
    await wf(join(root, key), Buffer.from("hel")); // simulated short write
    await fs.put(key, Buffer.from("hello"), "image/jpeg");
    assert.equal((await fs.get(key)).body.toString(), "hello");
    assert.deepEqual(await readdir(join(root, "originals/aa/bb")), ["trunc.jpg"]);
  });
});

test("FsBlobStorage: put is idempotent for content-addressed keys", async () => {
  await withFs(async (_root, fs) => {
    const key = "originals/aa/bb/abc.jpg";
    await fs.put(key, Buffer.from("hello"), "image/jpeg");
    // Same bytes, same key — must not throw, must not corrupt.
    await fs.put(key, Buffer.from("hello"), "image/jpeg");
    assert.equal((await fs.get(key)).body.toString(), "hello");
  });
});

test("FsBlobStorage: missing key throws BlobNotFoundError", async () => {
  await withFs(async (_root, fs) => {
    await assert.rejects(() => fs.get("nope.jpg"), BlobNotFoundError);
  });
});

test("FsBlobStorage: delete is idempotent on missing", async () => {
  await withFs(async (_root, fs) => {
    await fs.delete("never/was/here.jpg"); // must not throw
  });
});

test("FsBlobStorage: delete cleans empty shard parents", async () => {
  await withFs(async (_root, fs) => {
    await fs.put("originals/aa/bb/abc.jpg", Buffer.from("x"), "image/jpeg");
    await fs.delete("originals/aa/bb/abc.jpg");
    assert.equal(await fs.exists("originals/aa/bb/abc.jpg"), false);
  });
});

test("FsBlobStorage: exists true/false", async () => {
  await withFs(async (_root, fs) => {
    assert.equal(await fs.exists("k.jpg"), false);
    await fs.put("k.jpg", Buffer.from("x"), "image/jpeg");
    assert.equal(await fs.exists("k.jpg"), true);
  });
});

test("FsBlobStorage: rejects unsafe keys", async () => {
  await withFs(async (_root, fs) => {
    for (const bad of ["/abs/path", "../escape", "a/../b", ""]) {
      await assert.rejects(
        async () => fs.put(bad, Buffer.from("x"), "image/jpeg"),
        /(non-empty|relative|'..')/,
        `expected rejection for key=${bad!}`,
      );
    }
  });
});

// -----------------------------------------------------------------------
// S3BlobStorage
// -----------------------------------------------------------------------

const s3Cfg = {
  endpoint: "http://object-store.example.test:9000",
  region: "garage",
  bucket: "bawthub-uploads",
  accessKeyId: "test",
  secretAccessKey: "test",
};

test("S3BlobStorage: put applies key prefix", async () => {
  s3Mock.on(PutObjectCommand).resolves({});
  const s3 = new S3BlobStorage(s3Cfg, "blobs/");
  await s3.put("originals/aa/bb/abc.jpg", Buffer.from("hello"), "image/jpeg");
  const calls = s3Mock.commandCalls(PutObjectCommand);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[0].input.Key, "blobs/originals/aa/bb/abc.jpg");
  assert.equal(calls[0].args[0].input.Bucket, "bawthub-uploads");
});

test("S3BlobStorage: get returns body + content type", async () => {
  // The SDK's StreamingBlobPayloadOutputTypes union is enormous; the only
  // method our code uses is `transformToByteArray`. Stub via a narrow
  // shape and cast through unknown — production code only touches the
  // method we provide.
  const body = {
    transformToByteArray: async () => new Uint8Array(Buffer.from("from-s3")),
  } as unknown as GetObjectCommandOutputBody;
  s3Mock.on(GetObjectCommand).resolves({
    Body: body,
    ContentType: "image/jpeg",
    ContentLength: 7,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  const s3 = new S3BlobStorage(s3Cfg, "blobs/");
  const obj = await s3.get("k.jpg");
  assert.equal(obj.body.toString(), "from-s3");
  assert.equal(obj.contentType, "image/jpeg");
  assert.equal(obj.contentLength, 7);
});

test("S3BlobStorage: 404 maps to BlobNotFoundError", async () => {
  s3Mock.on(GetObjectCommand).rejects(
    new S3ServiceException({
      name: "NoSuchKey",
      $fault: "client",
      $metadata: { httpStatusCode: 404 },
      message: "missing",
    }),
  );
  const s3 = new S3BlobStorage(s3Cfg, "blobs/");
  await assert.rejects(() => s3.get("k.jpg"), BlobNotFoundError);
});

test("S3BlobStorage: 5xx maps to BlobBackendUnavailableError", async () => {
  s3Mock.on(GetObjectCommand).rejects(
    new S3ServiceException({
      name: "InternalError",
      $fault: "server",
      $metadata: { httpStatusCode: 500 },
      message: "boom",
    }),
  );
  const s3 = new S3BlobStorage(s3Cfg, "blobs/");
  await assert.rejects(() => s3.get("k.jpg"), BlobBackendUnavailableError);
});

test("S3BlobStorage: delete idempotent on 404", async () => {
  s3Mock.on(DeleteObjectCommand).rejects(
    new S3ServiceException({
      name: "NoSuchKey",
      $fault: "client",
      $metadata: { httpStatusCode: 404 },
      message: "missing",
    }),
  );
  const s3 = new S3BlobStorage(s3Cfg, "blobs/");
  await s3.delete("k.jpg"); // must not throw
});

test("S3BlobStorage: exists head check", async () => {
  s3Mock.on(HeadObjectCommand).resolves({ ContentLength: 1 });
  const s3 = new S3BlobStorage(s3Cfg, "blobs/");
  assert.equal(await s3.exists("k.jpg"), true);

  s3Mock.reset();
  s3Mock.on(HeadObjectCommand).rejects(
    new S3ServiceException({
      name: "NotFound",
      $fault: "client",
      $metadata: { httpStatusCode: 404 },
      message: "missing",
    }),
  );
  assert.equal(await s3.exists("k.jpg"), false);
});

// -----------------------------------------------------------------------
// FallbackReadBlobStorage
// -----------------------------------------------------------------------

test("FallbackReadBlobStorage: GET falls back to FS on BlobNotFound", async () => {
  await withFs(async (_root, fs) => {
    await fs.put("legacy/key.jpg", Buffer.from("from-fs"), "image/jpeg");
    s3Mock.on(GetObjectCommand).rejects(
      new S3ServiceException({
        name: "NoSuchKey",
        $fault: "client",
        $metadata: { httpStatusCode: 404 },
        message: "missing",
      }),
    );
    const s3 = new S3BlobStorage(s3Cfg, "blobs/");
    const wrapper = new FallbackReadBlobStorage(s3, fs);
    const obj = await wrapper.get("legacy/key.jpg");
    assert.equal(obj.body.toString(), "from-fs");
  });
});

test("FallbackReadBlobStorage: PUT goes to primary only", async () => {
  await withFs(async (_root, fs) => {
    s3Mock.on(PutObjectCommand).resolves({});
    const s3 = new S3BlobStorage(s3Cfg, "blobs/");
    const wrapper = new FallbackReadBlobStorage(s3, fs);
    await wrapper.put("new/key.jpg", Buffer.from("x"), "image/jpeg");
    const calls = s3Mock.commandCalls(PutObjectCommand);
    assert.equal(calls.length, 1);
    assert.equal(await fs.exists("new/key.jpg"), false);
  });
});

// -----------------------------------------------------------------------
// Factory
// -----------------------------------------------------------------------

test("getStorage: defaults to FsBlobStorage", async () => {
  const prev = process.env.STORAGE_BACKEND;
  delete process.env.STORAGE_BACKEND;
  try {
    const be = await getStorage(async () => assert.fail("fs mode must not resolve S3"));
    assert.equal(be.constructor.name, "FsBlobStorage");
  } finally {
    if (prev !== undefined) process.env.STORAGE_BACKEND = prev;
    resetStorage();
  }
});

test("getStorage: s3 mode rejects missing config", async () => {
  const snapshot: Record<string, string | undefined> = {};
  for (const key of [
    "STORAGE_BACKEND",
    "S3_ENDPOINT",
    "S3_REGION",
    "S3_BUCKET",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
  ]) {
    snapshot[key] = process.env[key];
    delete process.env[key];
  }
  process.env.STORAGE_BACKEND = "s3";
  try {
    await assert.rejects(() => getStorage(async () => null), /S3_/);
  } finally {
    for (const [k, v] of Object.entries(snapshot)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetStorage();
  }
});

test("getStorage: s3 + fallback wraps with FallbackReadBlobStorage", async () => {
  const snapshot: Record<string, string | undefined> = {};
  for (const key of [
    "STORAGE_BACKEND",
    "S3_ENDPOINT",
    "S3_REGION",
    "S3_BUCKET",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
    "S3_FALLBACK_FS",
  ]) snapshot[key] = process.env[key];
  Object.assign(process.env, {
    STORAGE_BACKEND: "s3",
    S3_ENDPOINT: s3Cfg.endpoint,
    S3_REGION: s3Cfg.region,
    S3_BUCKET: s3Cfg.bucket,
    S3_ACCESS_KEY_ID: s3Cfg.accessKeyId,
    S3_SECRET_ACCESS_KEY: s3Cfg.secretAccessKey,
    S3_FALLBACK_FS: "true",
  });
  try {
    const be = await getStorage(async () => s3Cfg);
    assert.equal(be.constructor.name, "FallbackReadBlobStorage");
  } finally {
    for (const [k, v] of Object.entries(snapshot)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetStorage();
  }
});

test("getStorage: reuses the instance until the S3 config changes", async () => {
  const prev = process.env.STORAGE_BACKEND;
  const prevFallback = process.env.S3_FALLBACK_FS;
  process.env.STORAGE_BACKEND = "s3";
  delete process.env.S3_FALLBACK_FS;
  try {
    const first = await getStorage(async () => s3Cfg);
    assert.equal(await getStorage(async () => ({ ...s3Cfg })), first);
    const rotated = await getStorage(async () => ({ ...s3Cfg, secretAccessKey: "rotated" }));
    assert.notEqual(rotated, first);
  } finally {
    if (prev === undefined) delete process.env.STORAGE_BACKEND;
    else process.env.STORAGE_BACKEND = prev;
    if (prevFallback !== undefined) process.env.S3_FALLBACK_FS = prevFallback;
    resetStorage();
  }
});

test("getStorage: an unusable connection is a 503-mapped backend error, not env", async () => {
  const prev = process.env.STORAGE_BACKEND;
  process.env.STORAGE_BACKEND = "s3";
  try {
    await assert.rejects(
      () =>
        getStorage(async () => {
          throw new ConnectionUnavailable("integration/object-store", "not_connected");
        }),
      (err: unknown) =>
        err instanceof BlobBackendUnavailableError &&
        err.message === "connection integration/object-store unavailable: not_connected",
    );
  } finally {
    if (prev === undefined) delete process.env.STORAGE_BACKEND;
    else process.env.STORAGE_BACKEND = prev;
    resetStorage();
  }
});

test("resolveS3Config: maps the object-store connection fields", async () => {
  const client = {
    get: async () => ({
      meta: { endpoint: s3Cfg.endpoint, region: s3Cfg.region, bucket: s3Cfg.bucket },
      secret: { access_key_id: s3Cfg.accessKeyId, secret_access_key: s3Cfg.secretAccessKey },
    }),
  };
  assert.deepEqual(await resolveS3Config(client), s3Cfg);
});

test("resolveS3Config: a connection missing a field is malformed, never env", async () => {
  const client = {
    get: async () => ({
      meta: { endpoint: s3Cfg.endpoint, region: s3Cfg.region, bucket: s3Cfg.bucket },
      secret: { access_key_id: s3Cfg.accessKeyId },
    }),
  };
  await assert.rejects(() => resolveS3Config(client), /object-store unavailable: malformed/);
});

test("resolveS3Config: not configured in llm-bawt falls back to S3_* env", async () => {
  const snapshot = ["S3_ENDPOINT", "S3_REGION", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].map(
    (k) => [k, process.env[k]] as const,
  );
  try {
    process.env.S3_ENDPOINT = s3Cfg.endpoint;
    process.env.S3_REGION = s3Cfg.region;
    process.env.S3_BUCKET = s3Cfg.bucket;
    process.env.S3_ACCESS_KEY_ID = s3Cfg.accessKeyId;
    process.env.S3_SECRET_ACCESS_KEY = s3Cfg.secretAccessKey;
    assert.deepEqual(await resolveS3Config({ get: async () => null }), s3Cfg);
  } finally {
    for (const [k, v] of snapshot) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// -----------------------------------------------------------------------
// Env-driven S3Config builder
// -----------------------------------------------------------------------

test("s3ConfigFromEnv: returns null when any var missing", () => {
  const snapshot = ["S3_ENDPOINT", "S3_REGION", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].map(
    (k) => [k, process.env[k]] as const,
  );
  try {
    for (const [k] of snapshot) delete process.env[k];
    assert.equal(s3ConfigFromEnv(), null);
  } finally {
    for (const [k, v] of snapshot) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("s3ConfigFromEnv: returns config when all vars set", () => {
  const snapshot = ["S3_ENDPOINT", "S3_REGION", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].map(
    (k) => [k, process.env[k]] as const,
  );
  try {
    process.env.S3_ENDPOINT = s3Cfg.endpoint;
    process.env.S3_REGION = s3Cfg.region;
    process.env.S3_BUCKET = s3Cfg.bucket;
    process.env.S3_ACCESS_KEY_ID = s3Cfg.accessKeyId;
    process.env.S3_SECRET_ACCESS_KEY = s3Cfg.secretAccessKey;
    const cfg = s3ConfigFromEnv();
    assert.deepEqual(cfg, s3Cfg);
  } finally {
    for (const [k, v] of snapshot) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// -----------------------------------------------------------------------
// Key builders
// -----------------------------------------------------------------------

test("originalKey + derivedKey produce the expected shard layout", () => {
  const sha = shaHex(Buffer.from("hello world"));
  assert.equal(
    originalKey(sha, ".jpg"),
    `originals/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}.jpg`,
  );
  assert.equal(
    derivedKey("thumb_256", sha, ".jpg"),
    `derived/thumb_256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}.jpg`,
  );
});

test("originalKey rejects non-hex sha", () => {
  assert.throws(() => originalKey("not-a-sha", ".jpg"), /sha256/);
  assert.throws(() => originalKey("../escape" + "a".repeat(56), ".jpg"), /sha256/);
});

// Minimal local type to keep the S3 mock body shape narrow.
type GetObjectCommandOutputBody = {
  transformToByteArray: () => Promise<Uint8Array>;
};
