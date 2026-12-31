# Notification relay for the iPhone app

Apple only accepts notifications for an app when they are signed with its
publisher's key. The App Store app is published by BawtHub, so a BawtHub server
that belongs to someone else can't send to it directly. This Cloudflare Worker
signs the message and passes it to Apple.

It is used only when a person turns it on in the app. A server with its own
Apple key sends straight to Apple and never uses it.

## What it sees

| Sees | Doesn't see |
|---|---|
| Apple's code for the phone | the text, title or picture |
| when, how big, notification or call | which bot, chat or person |
| the sending server's internet address | the server's name or web address |

BawtHub servers encrypt each message (AES-256-GCM) with a key the phone made for
that server. The key never comes here, so the relay can't check the encryption:
it only refuses anything that isn't shaped like it. A message the phone can't
decrypt shows as "BawtHub: New message", never as what was sent.

It stores one thing: its own current Apple token. It writes no logs, and request
logs are off in `wrangler.toml`. Cloudflare runs the machines, so it sees the
same details, and it keeps its own traffic records for a month or more, which
can include the sending address. We can't turn those off. The app, the
privacy policy and the store listing make these same claims: a change here
changes them too.

## Request

`POST /v1/push` with `{ "endpoint", "sealed", "ttl", "ring"? }`: Apple's address
for the phone, the encrypted message in base64, seconds to keep trying, and
whether it's a call. Any other field is refused.

| Answer | Meaning |
|---|---|
| 200 | Apple took it |
| 410, or 400 with `BadDeviceToken` | the phone is gone; forget it |
| 429 | over a limit; try later |
| 403 | blocked |
| 502, 503 | trouble here or at Apple |

## Abuse

- A sender must have the phone's code, which is long, random and only given to
  a server the person turned notifications on for. It reaches our app only.
- The relay keeps no list of phones, so it can't tell whether a person chose the
  relay. The app and the server see to that: the server uses it only for a phone
  that sent it a key. A server someone altered, holding a phone's code, could
  send that phone the generic line above, within the limits.
- Per minute: 30 notifications and 3 calls for each phone, 300 requests for each
  sending address (an IPv6 /64 counts as one). Cloudflare counts per location,
  so these are approximate.
- To cut one off, add it to `BLOCKED` in the Worker's settings, separated by
  commas: the sending address (IPv6 as `2001:db8:0:1::/64`), or the SHA-256 of
  the phone's code in hex.

## Publishing

Set `APPLE_KEY` (the `.p8` text) as a secret, and `APPLE_KEY_ID` and
`APPLE_TEAM_ID` as variables. Use a key limited to `com.bawthub.app`, never a
team-wide one. After publishing, check in Cloudflare that the Worker's logs are
off.

```sh
node --test services/push-relay/worker.test.mjs
```
