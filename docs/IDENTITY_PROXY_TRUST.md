# Explicit proxy trust

Forwarded identity headers are **untrusted by default**, including in production.
`NODE_ENV=production` never authenticates a caller. Only an installation whose
authenticated reverse proxy strips and replaces identity headers should opt into
`BAWTHUB_IDENTITY_HEADERS=trusted`. Prefer sign-in sessions for new installations.

An identity header is believed only when the request also carries the proxy's
shared secret, so a container or LAN client that reaches the frontend without
going through the proxy can't claim to be someone:

| Setting | Meaning |
|---|---|
| `BAWTHUB_IDENTITY_PROXY_SECRET_FILE` or `BAWTHUB_IDENTITY_PROXY_SECRET` | The secret, 32 or more characters (`openssl rand -hex 32`). Missing or unusable: identity headers are ignored and the server says so at startup. |
| `X-BawtHub-Proxy-Secret` | The request header the proxy sets to that secret, on every `/api/` request it has authenticated (WebSocket upgrades included). It must replace any value the client sent. |
| `BAWTHUB_IDENTITY_HEADER` | The one header that names the person: an email address, or the user id itself. Default `X-Forwarded-Email`. No other header is read. |

To rotate the secret, change the file and the proxy together; the file is read
on every request.

The repository-root `frontend-prod` service explicitly retains its existing
legacy opt-in. That is compatibility for an existing proxy-backed installation,
not the default for the tenant installer or application code. Migrating an
existing owner to sessions is a separate sign-in change requiring their consent.

## Origin checks and forwarded hosts

The origin guard normally compares the browser's Origin with the actual Host.
It honors X-Forwarded-Host only when the **socket peer**, not an address asserted
in another header, matches `AuthSettings.trustedProxies` in the database. The
same decision applies to HTTP, voice WebSocket upgrades and route-local
integration/Keep mutation checks. X-Forwarded-Proto follows that decision too.

Trusted proxies are explicit IP addresses or CIDRs using the same parser as
sign-in's client-IP resolver. Invalid entries grant no trust. An unavailable
settings read falls back to the actual Host; it never enables header trust.
There is no implicit loopback, container-network or private-address exception.
A configured proxy must sanitize forwarded headers before passing them on.

Vite's same-origin `/api` and `/api/v1` proxies preserve Host rather than
rewriting it and relying on forwarded metadata. They therefore work with an
empty trusted-proxy list. A different reverse proxy that rewrites Host needs an
explicit trusted peer entry, or should preserve the public Host instead.

Neither this origin policy nor trusting a proxy's host grants user identity.
Session, identity and service-credential admission remain separate checks.
