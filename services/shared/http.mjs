// What our small public Workers share.

// A JSON object up to `limit` bytes, or null.
export async function readJson(request, limit) {
  try {
    // A leading byte order mark is allowed here; readText leaves it in.
    const body = JSON.parse((await readText(request, limit)).replace(/^\ufeff/, ''));
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

// A JSON request's own text, exactly as sent, up to `limit` bytes, or null.
export async function readText(request, limit = 64 * 1024) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '') || !request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function reply(status, body, extraHeaders = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...extraHeaders } });
}

// An IPv6 host can rotate freely inside its /64, so that prefix is the client.
export function clientNetwork(ip) {
  if (!ip) return null;
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  if (right.at(-1)?.includes('.') || left.length + right.length > 8) return null;
  const full = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  if (full.length !== 8 || !full.every((p) => /^[0-9a-f]{1,4}$/.test(p))) return null;
  return `${full.slice(0, 4).map((p) => p.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

// Whether the request carries the operator's token.
export async function adminAuthorized(request, secret) {
  if (typeof secret !== 'string' || secret.length < 32) return false;
  const given = /^Bearer (\S{32,512})$/.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!given) return false;
  // Compare digests so the check takes the same time however much matches.
  const digest = async (value) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(given), digest(secret)]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function retryAfter(now, until) {
  return reply(429, { error: 'try_later' }, { 'Retry-After': String(Math.max(1, Math.ceil((until - now) / 1000))) });
}
