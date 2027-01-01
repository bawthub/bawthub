#!/usr/bin/env node
// bh-crypt encrypt|decrypt: locks and opens the files of a backup (TASK-5096).
// deploy/backup.sh runs it from the installed frontend image.
//
// stdin   the backup key, exactly 44 characters with no newline, and then the
//         data straight after it. It is 32 random bytes made only for backups,
//         not the key that locks saved logins.
// stdout  the encrypted or decrypted data
// exit    0 done, 1 could not read or write, 2 wrong usage or not a key,
//         3 this key doesn't open the file (nothing was written),
//         4 not an encrypted file, or damaged or cut short
//
// Decrypting writes as it reads, so a damaged end is only found at the end: use
// the output only after exit 0. The key and the data never appear in a message.
//
// The file is standard age (age-encryption.org/v1) with a passphrase derived
// from the key. Changing INFO or the derivation makes older backups unreadable.
import { hkdfSync } from "node:crypto";
import { Decrypter, Encrypter } from "age-encryption";

const KEY_LENGTH = 44;
const INFO = "bawthub.backup/v2 age passphrase";
// The key is already 256 random bits, so slow stretching adds nothing. Fixed, so
// a tampered file can't ask for a gigabyte of memory either.
const WORK_FACTOR = 14;

class Stop extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const input = process.stdin[Symbol.asyncIterator]();
async function readChunk() {
  try {
    const { done, value } = await input.next();
    return done ? null : value;
  } catch {
    throw new Stop(1, "could not read the input");
  }
}

/** The key, and whatever data arrived in the same read. */
async function readKey() {
  let head = Buffer.alloc(0);
  while (head.length < KEY_LENGTH) {
    const chunk = await readChunk();
    if (chunk === null) break;
    head = Buffer.concat([head, chunk]);
  }
  const key = head.subarray(0, KEY_LENGTH).toString("latin1");
  if (!/^[A-Za-z0-9_-]{43}=$/.test(key)) throw new Stop(2, "the input doesn't start with a backup key");
  return { key, rest: head.subarray(KEY_LENGTH) };
}

function passphraseFrom(key) {
  return Buffer.from(hkdfSync("sha256", Buffer.from(key, "base64url"), "", INFO, 32)).toString("base64url");
}

async function* dataAfter(rest) {
  if (rest.length > 0) yield rest;
  for (let chunk = await readChunk(); chunk !== null; chunk = await readChunk()) yield chunk;
}

function write(chunk) {
  return new Promise((resolve, reject) => {
    process.stdout.write(chunk, (error) => (error ? reject(new Stop(1, "could not write the output")) : resolve()));
  });
}

function encrypt(data, passphrase) {
  const age = new Encrypter();
  age.setPassphrase(passphrase);
  age.setScryptWorkFactor(WORK_FACTOR);
  return age.encrypt(data);
}

function decrypt(data, passphrase) {
  const age = new Decrypter();
  // Tried in this order, each only when the one before didn't open the file.
  age.addIdentity({
    unwrapFileKey(stanzas) {
      const [kind, , factor] = stanzas[0].args;
      if (stanzas.length !== 1 || kind !== "scrypt" || factor !== String(WORK_FACTOR)) throw new Error("not made by bh-crypt");
      return null;
    },
  });
  age.addPassphrase(passphrase);
  age.addIdentity({ unwrapFileKey() { throw new Stop(3, "this key doesn't open the file"); } });
  return age.decrypt(data);
}

async function main() {
  const [mode, ...extra] = process.argv.slice(2);
  if (extra.length > 0 || (mode !== "encrypt" && mode !== "decrypt")) throw new Stop(2, "usage: bh-crypt encrypt|decrypt");
  const { key, rest } = await readKey();
  const run = mode === "encrypt" ? encrypt : decrypt;
  for await (const chunk of await run(ReadableStream.from(dataAfter(rest)), passphraseFrom(key))) await write(chunk);
}

process.stdout.on("error", () => {}); // reported by write()
let code = 0;
try {
  await main();
} catch (error) {
  // Only our own messages are shown; a library's could quote the file.
  const stop = error instanceof Stop ? error : new Stop(4, "not an encrypted file, or it is damaged or cut short");
  process.stderr.write(`bh-crypt: ${stop.message}\n`);
  code = stop.code;
}
process.exit(code);
