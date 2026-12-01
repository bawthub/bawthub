import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { InspectionViewport } from "./inspectionRenderer";
import type { InspectionCaller } from "./inspectionSessions";

export const INSPECTION_MAC_HEADER = "X-BawtHub-Inspection-Mac";
export const INSPECTION_MAX_BODY = 2048;
const PURPOSE = "bawthub:inspection:tasks:v1\0";
const OPERATION = "observe_tasks";
const AUDIENCE = "bawthub-internal";
const TTL_MS = 15_000;
const NONCE_LIMIT = 1024;
const HEX_32 = /^[a-f0-9]{32}$/;
const HEX_64 = /^[a-f0-9]{64}$/;
const SUBJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const FIELDS = ["op", "aud", "iat", "exp", "nonce", "origin", "accountId", "userId", "botId", "viewport"] as const;
const decode = new TextDecoder("utf-8", { fatal: true });

/** No plaintext environment fallback. Reopen the app's atomic export on every use. */
export function readInspectionAttestationKey(env = process.env): Buffer | null {
  const path = env.BAWTHUB_INSPECTION_KEY_FILE?.trim();
  if (!path) return null;
  try {
    const raw = readFileSync(path);
    if (raw.length !== 65 || raw[64] !== 10) return null;
    const hex = raw.toString("latin1", 0, 64);
    return HEX_64.test(hex) ? Buffer.from(hex, "hex") : null;
  } catch {
    return null;
  }
}

export type InspectionAttestation = { caller: InspectionCaller; viewport: InspectionViewport };

type VerifierOptions = {
  origin: string;
  key: () => Buffer | null;
  now?: () => number;
  processStartedAt?: number;
};

/** One verifier on the single internal web listener; not a multi-replica replay cache. */
export function createInspectionAttestationVerifier({
  origin, key, now = Date.now, processStartedAt = Math.floor(performance.timeOrigin),
}: VerifierOptions) {
  const consumed = new Map<string, number>();
  let latestTime = processStartedAt;
  return (body: Uint8Array, signature: string | undefined): InspectionAttestation | null => {
    if (!body.byteLength || body.byteLength > INSPECTION_MAX_BODY || !signature || !HEX_64.test(signature)) return null;
    const secret = key();
    if (secret?.length !== 32) return null;
    const expected = createHmac("sha256", secret).update(PURPOSE).update(body).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return null;

    let value: unknown;
    try {
      value = JSON.parse(decode.decode(body));
    } catch {
      return null;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).length !== FIELDS.length || !FIELDS.every((field) => Object.hasOwn(value, field))) return null;
    const { op, aud, iat, exp, nonce, origin: claimedOrigin, accountId, userId, botId, viewport } = value as Record<string, unknown>;
    if (op !== OPERATION || aud !== AUDIENCE || claimedOrigin !== origin
      || typeof nonce !== "string" || !HEX_32.test(nonce)
      || typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)
      || typeof userId !== "string" || !SUBJECT_ID.test(userId)
      || typeof botId !== "string" || !SUBJECT_ID.test(botId)
      || (viewport !== "phone" && viewport !== "desktop")) return null;

    // Never revive a pruned nonce on a wall-clock rollback. A fresh web
    // process also refuses attestations issued before it started.
    const time = latestTime = Math.max(latestTime, now());
    if (typeof iat !== "number" || !Number.isSafeInteger(iat) || iat <= processStartedAt || iat > time
      || typeof exp !== "number" || !Number.isSafeInteger(exp) || exp <= time || exp - iat !== TTL_MS) return null;
    for (const [id, until] of consumed) if (until <= time) consumed.delete(id);
    if (consumed.has(nonce) || consumed.size >= NONCE_LIMIT) return null;
    consumed.set(nonce, exp);
    return { caller: { accountId, userId, botId, origin }, viewport };
  };
}
