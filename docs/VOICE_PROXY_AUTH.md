# Voice backend proxy credential

The browser reaches the Python voice backend only through the frontend's
same-origin `/api/v1/*` Hono proxy (HTTP and WebSocket), which applies sign-in.
To stop other paths (an edge rule, a published port) from skipping sign-in:

- **Frontend** (`BAWTHUB_VOICE_PROXY_TOKEN_FILE`): when set, the proxy adds
  `X-BawtHub-Voice-Proxy-Token` to every forwarded request and
  upgrade. A caller-supplied copy of the header is always stripped. Set only for
  internal backends (root compose and the bundled tenant voice overlay). The
  external-voice overlay never sets it, so no internal token is sent to
  `EXTERNAL_VOICE_URL`; an external backend stays gated by Hono alone.
- **Backend** (`BAWTHUB_VOICE_REQUIRE_PROXY_TOKEN_FILE`): when set, every HTTP
  and WebSocket request except `/v1/health` and `/api/build_info` must carry the
  matching header (constant-time compare). Configured but missing, empty,
  unreadable or shorter than 32 characters fails closed. Unset keeps the old,
  unchecked behavior. The file is re-read per request.
- **Edge** (`deploy/traefik/dynamic/routes.yml`): canonical hosts send
  `/api/v1` to the frontend routers, not the backend catch-all.

Both file variables name **seed files**. `BAWTHUB_VOICE_PROXY_AUTH_MODE` selects
exactly one wire format on the frontend and backend:

- Unset or `legacy`: preserve the previous raw-token format.
- `derived-v1`: send/accept only the domain-separated credential below.
- Any other value: fail closed (HTTP proxy 503, backend 401/WS refusal).

This deployment switch defaults to legacy so compatible code can be shipped
before a coordinated wire migration. It does not weaken backend enforcement
or accept two credentials at once. Set the same mode on both sides.
An installation already using derived credentials must explicitly keep
`derived-v1` during an upgrade; the mode is never inferred from a credential.

In `derived-v1`, the shared TypeScript/Python protocol is:

```
key = UTF-8(seed after the existing file loader's whitespace trim)
message = UTF-8("bawthub/voice-proxy/v1")
credential = lowercase hex HMAC-SHA256(key, message)
```

Both sides reread the process environment and seed per request. Changing the
domain label is a wire migration. In derived-v1, the raw seed is never accepted
as a proxy header. The derived credential cannot authenticate to the
service-token API.

## Direct clients and Home Assistant

The Home Assistant `bawthub_tts` integration's `proxy_token` must match the
backend's selected mode. Replace its existing raw value with the **derived**
credential in the same window that enables derived-v1.

In a private terminal inside the upgraded voice backend's environment, run:

```
python -m bawthub.proxy_auth --print-derived-token
```

It reads `BAWTHUB_VOICE_REQUIRE_PROXY_TOKEN_FILE` and always prints only the
derived credential, even while the request mode is legacy. Do not run it into
CI logs, a recorded bot command or a shared terminal. Treat its output as a
secret: transfer it privately into the Home
Assistant integration's `proxy_token`, then discard the terminal output.
Reconfigure that value after rotating the seed; Hono and Python see seed
rotation without a restart, but a direct client's stored value cannot update
itself.

Alternatively, a caller using the frontend origin must satisfy Hono's identity
checks; a voice proxy credential does not replace a session or service identity.

On dev, `/api/v1` reaches Hono through Vite's `/api/v1` proxy entry, which
has `ws: true` so WebSocket upgrades are forwarded.

## Activation order

Ship matching Hono/Python support with the deployment mode unset (legacy).
These releases remain compatible with old peers; publishing code alone does
not enable derived-v1. There is no per-request dependency on llm-bawt settings.

Enable derived-v1 in a short coordinated maintenance window. Set
`BAWTHUB_VOICE_PROXY_AUTH_MODE=derived-v1` for every frontend and the backend,
and set the direct llm-bawt clients' protected global
`voice_backend_auth_mode` to `derived-v1` in that same window. Their absent-row
default remains legacy. Reconfigure HA's credential before reopening voice.
There is no automatic fallback or dual-token compatibility.

Stage matching frontend and voice-backend code from the reviewed revision.
For tenants, publish the voice image and update the digest-pinned `VOICE_BACKEND_IMAGE_REF`;
updating only the frontend pin is insufficient. Existing Home Assistant direct
clients must receive their derived credential in the same window.

Env changes require recreation, not a restart; source/image changes require
the applicable build or image update. Keep canonical `/api/v1` edge routes
pointing to Hono. Verify HTTP and WebSocket positive controls through Hono,
anonymous and raw-seed refusal directly at the backend, and signed-out refusal
at Hono when sessions are on. Prove the paired change on a tenant first.

## Rollback (order matters)

Keep the prior matching image pair and configuration until acceptance passes.
If the migration fails, restore the deployment mode on both sides and the exact
prior direct-client global setting, plus the prior Home Assistant value. Restore
the matching image pair if necessary. Do not disable backend enforcement or
bypass Hono as a rollback shortcut.
