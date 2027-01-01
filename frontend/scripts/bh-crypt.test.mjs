import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { hkdfSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Decrypter, Encrypter } from "age-encryption";

const SCRIPT = fileURLToPath(new URL("./bh-crypt.mjs", import.meta.url));
const BLOCK = 64 * 1024;
const newKey = () => `${randomBytes(32).toString("base64url")}=`;
const KEY = newKey();

/** Runs the tool with these stdin pieces, each sent as its own write. */
function run(args, ...pieces) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args]);
    const out = [];
    let err = "";
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.stdin.on("error", () => {}); // it may stop before reading everything
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out: Buffer.concat(out), err }));
    void (async () => {
      for (const piece of pieces) {
        await new Promise((sent) => child.stdin.write(piece, sent));
        await new Promise((later) => setTimeout(later, 5));
      }
      child.stdin.end();
    })();
  });
}

async function locked(data, key = KEY) {
  const { code, out, err } = await run(["encrypt"], key, data);
  assert.equal(code, 0, err);
  return out;
}

const passphrase = (key) =>
  Buffer.from(hkdfSync("sha256", Buffer.from(key, "base64url"), "", "bawthub.backup/v2 age passphrase", 32)).toString("base64url");

test("data comes back unchanged at every size around a block", async () => {
  for (const size of [0, 1, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK, 5 * BLOCK + 17]) {
    const data = randomBytes(size);
    const { code, out, err } = await run(["decrypt"], KEY, await locked(data));
    assert.equal(code, 0, err);
    assert.ok(out.equals(data), `${size} bytes`);
  }
});

test("the key and the data may arrive split or joined anywhere", async () => {
  const data = Buffer.from("\n first byte is a newline");
  const file = await locked(data);
  const joined = Buffer.concat([Buffer.from(KEY), file]);
  for (const pieces of [[joined], [KEY.slice(0, 10), KEY.slice(10), file], [joined.subarray(0, 50), joined.subarray(50)]]) {
    const { code, out } = await run(["decrypt"], ...pieces);
    assert.equal(code, 0);
    assert.ok(out.equals(data));
  }
});

test("the encrypted file is standard age, and holds neither the key nor the text", async () => {
  const text = "a private chat message";
  const file = await locked(text);
  assert.match(file.toString("latin1"), /^age-encryption\.org\/v1\n-> scrypt \S+ 14\n/);
  for (const secret of [text, KEY, KEY.slice(0, 43), passphrase(KEY)]) assert.equal(file.includes(secret), false);
  assert.equal(file.includes(Buffer.from(KEY, "base64url")), false);
  const age = new Decrypter();
  age.addPassphrase(passphrase(KEY));
  assert.equal(await age.decrypt(file, "text"), text);
  assert.equal(file.equals(await locked(text)), false, "each run uses fresh randomness");
});

test("a file made by the first version still opens", async () => {
  const saved = readFileSync(new URL("./fixtures/bh-crypt-v1.age", import.meta.url));
  const { code, out } = await run(["decrypt"], `${Buffer.alloc(32, 7).toString("base64url")}=`, saved);
  assert.equal(code, 0);
  assert.equal(out.toString(), "bawthub backup sample\n");
});

test("another key is refused before anything is written", async () => {
  const other = newKey();
  const { code, out, err } = await run(["decrypt"], other, await locked(randomBytes(3 * BLOCK)));
  assert.equal(code, 3);
  assert.equal(out.length, 0);
  assert.equal(err, "bh-crypt: this key doesn't open the file\n");
});

test("a changed, shortened, extended or plain file is never reported as good", async () => {
  const data = randomBytes(3 * BLOCK);
  const file = await locked(data);
  const changed = (at) => { const copy = Buffer.from(file); copy[at] ^= 1; return copy; };
  const cases = {
    "changed first block": changed(file.length - 2 * BLOCK - 100),
    "changed last byte": changed(file.length - 1),
    "cut mid block": file.subarray(0, file.length - 100),
    "cut at a block's end": file.subarray(0, file.length - BLOCK - 16),
    "cut in the header": file.subarray(0, 40),
    "extra bytes": Buffer.concat([file, Buffer.from("x")]),
    "plain file": Buffer.from("PGDMP not encrypted"),
    "nothing": Buffer.alloc(0),
  };
  for (const [name, bad] of Object.entries(cases)) {
    const { code, out, err } = await run(["decrypt"], KEY, bad);
    assert.equal(code, 4, name);
    assert.ok(out.length < data.length || out.equals(data), name);
    assert.ok(out.equals(data.subarray(0, out.length)), `${name}: only true data is written`);
    assert.equal(err, "bh-crypt: not an encrypted file, or it is damaged or cut short\n", name);
  }
});

test("a file asking for more memory than ours is refused, even with the right key", async () => {
  const age = new Encrypter();
  age.setPassphrase(passphrase(KEY));
  age.setScryptWorkFactor(15);
  const { code, out } = await run(["decrypt"], KEY, await age.encrypt("x"));
  assert.equal(code, 4);
  assert.equal(out.length, 0);
});

test("a malformed key or wrong usage is refused without repeating the input", async () => {
  for (const bad of ["", "short", "A".repeat(44), `${KEY.slice(0, 42)}+=`, `\n${KEY}`]) {
    const { code, out, err } = await run(["encrypt"], bad);
    assert.equal(code, 2);
    assert.equal(out.length, 0);
    assert.equal(err, "bh-crypt: the input doesn't start with a backup key\n");
  }
  for (const args of [[], ["open"], ["encrypt", KEY]]) {
    const { code, err } = await run(args, KEY);
    assert.equal(code, 2);
    assert.equal(err, "bh-crypt: usage: bh-crypt encrypt|decrypt\n");
  }
});

test("a reader that goes away ends it with an error", async () => {
  const child = spawn(process.execPath, [SCRIPT, "encrypt"]);
  child.stdin.on("error", () => {});
  child.stdout.once("data", () => child.stdout.destroy());
  child.stdin.write(KEY);
  const feed = setInterval(() => child.stdin.write(randomBytes(BLOCK)), 1);
  const code = await new Promise((resolve) => child.on("close", resolve));
  clearInterval(feed);
  assert.equal(code, 1);
});

test("the frontend image has it on the PATH", () => {
  const dockerfile = readFileSync(new URL("../Dockerfile.vite", import.meta.url), "utf8");
  const runner = dockerfile.slice(dockerfile.indexOf("AS runner"));
  assert.match(runner, /COPY --from=builder --chmod=755 \/app\/scripts\/bh-crypt\.mjs \.\/scripts\/bh-crypt\.mjs/);
  assert.match(runner, /ln -s \/app\/scripts\/bh-crypt\.mjs \/usr\/local\/bin\/bh-crypt/);
});
