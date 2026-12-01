# Content response policies

The app CSP starts in **Report-Only**. Only the exact deployment setting
`BAWTHUB_CSP_MODE=enforce` selects enforcement; missing, misspelled and other
values stay in Report-Only. There is no timed or automatic promotion.

Production Hono applies the policy to app HTML documents; Vite applies the same
candidate policy to its development documents. API/file responses keep their
own policies, not the app policy. No `default-src` or `img-src` is set:
external images keep loading exactly as before. Playground rendering and its
opaque-origin script sandbox are unchanged; no new playground network policy
or HTML wrapper is introduced.

## Reports and later enforcement

Browsers POST the legacy CSP report format to `/api/clog/csp-reports`, within
the existing frontend-owned logging prefix on dev, production and house ingress.
The write-only sink precedes both origin and identity checks so browser
reports, including reports from opaque-origin frames without identity headers,
are not silently lost. It has a 16 KiB body cap and a process-wide limit of
60 requests per minute. It never reads or mutates application data.

Logs retain **only** a fixed `built`/`vite` surface label, a validated directive
token and `report`/`enforce` disposition. URLs, queries, user identifiers,
samples, policy text and arbitrary report fields are neither retained nor
returned. A rate-limited window is logged explicitly and is not valid
zero-violation evidence. Reports are browser best effort, not a complete
security audit or an assurance that every browser delivered them.

Before considering enforcement:

1. Verify the deployed app document is actually Report-Only.
2. Cause one deliberate, isolated browser violation and verify its arrival in
   the correct surface's server logs. A manual POST alone does not prove the
   browser report path. Remove the temporary fixture.
3. Observe normal use of the **built app**, including attachments, voice,
   authenticated navigation and playground documents, with zero violations
   and no rate-limited/report-loss window. Vite/HMR traffic is separate
   diagnostic evidence, not grounds to weaken production policy.
4. Resolve real compatibility reports before explicitly changing the mode.
   The app policy is inherited by srcdoc frames: enforcement must not
   accidentally impose the held playground network restrictions.

The report phase provides no enforced app CSP or clickjacking protection.
`frame-ancestors 'self'` is the candidate for later enforcement so same-origin
viewers remain usable; do not claim protection merely from a Report-Only header.

## Files

Generic non-JSON passthroughs and uploads carry `nosniff` and `CSP: sandbox`.
The exact PDF MIME is exempt from sandbox to preserve Chromium's native viewer.
The upload route uses an explicit inline allowlist: supported raster/media
types, PDF, plain text, CSV, Markdown and JSON. Stored MIME parameters are
removed except a simple charset on those inert text/JSON types. Other types
(including XML/XHTML/XSLT, JavaScript, SVG and unknown/missing types) download.
SVG and other media subresources still render under `<img>`/audio/video.

Bytes, ordinary caching, disposition, range and transport headers are retained.
An old immutable browser cache entry can retain old headers until revalidation;
new server headers do not rewrite an already cached response.
