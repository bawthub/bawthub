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
  everything to the frontend; the backend route serves only other hosts.

Both file variables name **seed files**. The header always carries the
derived credential below, never the raw seed; there is no mode switch and no
dual-format acceptance.

The shared TypeScript/Python protocol is:

```
key = UTF-8(seed after the existing file loader's whitespace trim)
message = UTF-8("bawthub/voice-proxy/v1")
credential = lowercase hex HMAC-SHA256(key, message)
```

Both sides reread the seed per request. Changing the domain label is a wire
migration. The raw seed is never accepted as a proxy header. The derived credential cannot authenticate to the
service-token API.

## Direct clients and Home Assistant

The Home Assistant `bawthub_tts` integration's `proxy_token` must hold the
**derived** credential. An installation upgrading from a release that still
sent the raw seed must replace HA's stored raw value when it upgrades.

In a private terminal inside the upgraded voice backend's environment, run:

```
python -m bawthub.proxy_auth --print-derived-token
```

It reads `BAWTHUB_VOICE_REQUIRE_PROXY_TOKEN_FILE` and always prints only the
derived credential. Do not run it into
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

## Upgrading from the legacy raw-seed format

Earlier releases defaulted to sending the raw seed unless
`BAWTHUB_VOICE_PROXY_AUTH_MODE=derived-v1` was set. That variable is gone; the
frontend, voice backend and llm-bawt's direct voice clients all use the derived
credential. Update the frontend, voice backend (`VOICE_BACKEND_IMAGE_REF` for
tenants) and llm-bawt together, then reconfigure Home Assistant's
`proxy_token` as above. Keep canonical `/api/v1` edge routes pointing to Hono.
Do not disable backend enforcement or bypass Hono as a rollback shortcut.
