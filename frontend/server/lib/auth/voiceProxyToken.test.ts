import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deriveVoiceProxyToken, voiceProxyToken } from "./voiceProxyToken";
import { serviceTokenMatches } from "./serviceToken";

// Also pinned in tests/test_voice_proxy_auth.py. Fixture seed, not a real key.
const SEED = "v".repeat(40);
const VECTOR = "dd8e93cebe290185616abf0205545265abc5fdbdc317e35b628c799b518aa242";

test("voice credential matches the Python HMAC vector and trims the seed", () => {
  assert.equal(deriveVoiceProxyToken(SEED), VECTOR);
  assert.equal(deriveVoiceProxyToken(`  ${SEED}\n`), VECTOR);
  assert.notEqual(VECTOR, SEED);
  assert.equal(serviceTokenMatches(VECTOR, { BAWTHUB_SERVICE_TOKEN: SEED }), false);
});

test("the derived credential is sent and the seed is reread", () => {
  const directory = mkdtempSync(join(tmpdir(), "voice-derived-"));
  const file = join(directory, "seed");
  try {
    const env: NodeJS.ProcessEnv = { BAWTHUB_VOICE_PROXY_TOKEN_FILE: file, BAWTHUB_SERVICE_TOKEN: "s".repeat(40) };
    writeFileSync(file, `  ${SEED}\n`);
    assert.equal(voiceProxyToken(env), VECTOR);
    writeFileSync(file, "r".repeat(40));
    assert.equal(voiceProxyToken(env), deriveVoiceProxyToken("r".repeat(40)));
    assert.equal(voiceProxyToken({ BAWTHUB_SERVICE_TOKEN: SEED }), null);
    writeFileSync(file, "short");
    assert.throws(() => voiceProxyToken(env), /at least 32/);
    assert.throws(() => voiceProxyToken({ BAWTHUB_VOICE_PROXY_TOKEN_FILE: join(directory, "missing") }), /not readable/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
