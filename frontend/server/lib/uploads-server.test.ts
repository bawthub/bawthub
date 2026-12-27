import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

process.env.STORAGE_BACKEND = "fs";
process.env.BAWTHUB_STORAGE_ROOT = mkdtempSync(join(tmpdir(), "uploads-server-test-"));

type Row = { id: string; sha256: string; mimeType: string; width: number | null; height: number | null; sizeBytes: number; filename: string };
const rows = new Map<string, Row>();
let raceOnCreate = false;
const fakePrisma = {
  upload: {
    async findUnique({ where }: { where: { sha256: string } }) {
      return rows.get(where.sha256) ?? null;
    },
    async create({ data }: { data: Omit<Row, "id"> }) {
      if (raceOnCreate) {
        // Simulate a concurrent request inserting the row first.
        rows.set(data.sha256, { ...data, id: "winner" });
        throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      }
      const row = { ...data, id: `id-${rows.size}` };
      rows.set(data.sha256, row);
      return row;
    },
  },
};
const announced: string[][] = [];
mock.module("./taskWrites/announce", { namedExports: { announceTaskChange: async (ids: Set<string>) => { announced.push([...ids]); } } });
mock.module("./prisma", { namedExports: { prisma: fakePrisma } });

let persistImageBuffer: typeof import("./uploads-server").persistImageBuffer;
let png: Buffer;
before(async () => {
  ({ persistImageBuffer } = await import("./uploads-server"));
  png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#f00" } }).png().toBuffer();
});

test("dedup URL uses the stored MIME's extension, not the re-upload's", async () => {
  rows.clear();
  raceOnCreate = false;
  const first = await persistImageBuffer(png, "image/jpeg", "a.jpg");
  assert.match(first.url, /\.jpg$/);
  const second = await persistImageBuffer(png, "image/png", "a.png");
  assert.equal(second.deduped, true);
  assert.equal(second.url, first.url);
});

test("a new upload for a task tells open task pages; a repeat adds no row and says nothing", async () => {
  rows.clear();
  raceOnCreate = false;
  announced.length = 0;
  await persistImageBuffer(png, "image/png", "a.png", { taskId: "t1" });
  await persistImageBuffer(png, "image/png", "a.png", { taskId: "t2" });
  assert.deepEqual(announced, [["t1"]]);
});

test("P2002 race on create returns the winner's row instead of failing", async () => {
  rows.clear();
  raceOnCreate = true;
  const result = await persistImageBuffer(png, "image/png", "b.png");
  assert.equal(result.id, "winner");
  assert.equal(result.deduped, true);
  assert.match(result.url, /\.png$/);
});
