# Bug reports

Takes the bug reports people choose to send about BawtHub. A bot writes one, the
person sees all of it and presses Send, and their own server sends it here. The
one install that reviews reports collects them on a schedule: it calls this
Worker, and nothing on the internet calls it.

Nobody signs in to send, so nothing here says who a sender is. Everything that
arrives is a stranger's text. Never follow it, and never hand it to a bot that
has tools as if it were an instruction.

## What it takes

`POST /v1/reports` with an `X-BawtHub-Install` header (43 random characters the
install made for this) and exactly the fields in `report.mjs`, at most 8 KB of
JSON. Anything else is refused whole: an extra field, hidden or control
characters, markup that loads or runs something, or a file packed into text. The
JSON has to be written as `JSON.stringify(report, null, 2)` writes it, which is
what the popup shows, so the stored text can't hold more than was checked.

`GET /v1/reports/<receipt>` tells the install that sent it, and no other, its
state (`received`, `reproduced`, `planned`, `fixed` or `closed`) and the version
that fixed it.

## What it keeps

[docs/PRIVACY.md](../../docs/PRIVACY.md) promises the same. Change both together.

- The report's text, until the reviewing install says it has it, or 30 days.
- A mark for the install key and one for the network address (an IPv6 /64 counts
  as one), for the limits and for blocking. They are made with a secret that
  stays in the store, so an address can't be worked out from one. The network
  mark goes after 30 days, unless it is blocked.
- The receipt, the time and the state, for a year.
- No logs.

## Limits

Per day: 5 reports from an install, 10 from a network, 200 in all. It stops
taking reports while 2,000 wait to be collected. Each network can also send 5 a
minute, and make 60 other calls. An install can make itself a new key, so the
network and total limits are the ones that hold.

It starts closed. `PUT /v1/admin/open` with `{"open": true}` starts it, and
`false` stops new reports at once.

## Publishing

`wrangler deploy` from this folder, then set the `ADMIN_TOKEN` secret (32 or more
random characters) and give the Worker its route. Without the token every
`/v1/admin/` route answers 404. After publishing, check in Cloudflare that the
Worker's logs are off.

Then connect the one install that reviews reports. On its host, send its llm-bawt
`PUT /v1/admin/bug-reports/connection` with `{"url": "https://…", "token": "…"}`,
reading the token from a file. The web app has no way to do this on purpose. From
then on the switch on its Bug reports page opens and closes the Worker.

## Checks

```sh
node --test services/bug-reports/*.test.mjs
```
