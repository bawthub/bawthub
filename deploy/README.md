# bawthub tenant bootstrap

One idempotent installer (`bootstrap.sh`) driven by one manifest (`tenant.env`)
turns any Docker host into a working bawthub. Three thin "doors" call the same
core:

1. **local** — `git clone && ./bootstrap.sh` (the VM today; the 1-click "run it
   in my Docker" path). **This is the only door built now.**
2. **cloud-init** — first-boot hook runs the same `bootstrap.sh`. *(seam only)*
3. **tofu** — `tofu apply` provisions the box, then hands off to `bootstrap.sh`.
   *(DEFERRED — designed as a thin wrapper, zero rework when it lands.)*

The seam that keeps 2 and 3 free later: **all tenant-specific input is the
manifest file + the `bootstrap.sh` entrypoint.** A door's only job is to place a
`tenant.env` on the box and invoke the entrypoint.

---

## The two knobs

### Repository workspace

In **Repos → Add repository → Clone from URL**, paste a credential-free HTTPS
or Git SSH URL. Folder name and branch are optional. The bridge clones into
its shared workspace and the frontend automatically tracks the checkout.
GitHub SSH URLs use HTTPS so the connected GitHub provider supplies credentials;
connect GitHub in Providers for private repositories. Other SSH hosts need
preconfigured SSH access and known host keys; the clone never opens a prompt.

Every install also keeps public clones of BawtHub and llm-bawt at the running
version in `~/.local/share/bawthub/<tenant>/source` (override with
`BAWTHUB_SOURCE_CHECKOUTS_DIR`), bound read-write into every bridge at
`/home/bridge/dev/bawthub` and `/home/bridge/dev/llm-bawt`, so bots can read
how the system works. Each install or update moves them to the running
version; a checkout with local edits or commits is left alone with a note,
and a download failure never stops the install.

The `bridge-dev` named volume is writable only in the bridge and mounted
read-only at `/repos` in the frontend. The app uses the internal bridge HTTP
endpoint, configured by `LLM_BAWT_WORKSPACE_BRIDGE_URL` (the tenant Compose
default is `http://agent-bridge:8681`). A global DB setting
`workspace.bridge_url` overrides that deployment default, including for a
different bridge implementation sharing the same workspace. No bot-specific
URL selection or provider credentials are stored in repository URLs.

Clones time out after two minutes. Duplicate folder names are refused; failed
clones remove only their own staging directory. If a clone succeeds but cannot
be tracked, use **Browse folders** to recover it—files are never deleted to
roll back a tracking failure.

### 1. `MODE` — explicit overlay selection (NOT auto-detect)

Compose analog of Kustomize overlays. Auto-detecting the environment means a
silent wrong-env bringup that is undebuggable; an explicit knob plus
`docker compose config` shows the merged truth *before* anything starts.

| MODE   | What it is                                             | Overlay adds            |
| ------ | ------------------------------------------------------ | ----------------------- |
| `prod` | baked images (GHCR digests; `IMAGE_SOURCE=local` for test tenants), mount-free, repaveable (cattle) | DB, embeddings and voice overlays |
| `dev`  | VM-local llm-bawt worktree, same tenant DB/Redis and frontend | `dev.yml` source and venv mounts |

### 2. `EXTERNAL_<SVC>_*` — local-first, external opt-in (compose profiles)

Every critical service defaults to a **local container**. Setting the
`EXTERNAL_<SVC>_*` keys for a service points it at an existing external one and
**drops the local container.** This is orthogonal to `MODE` — it is *which
services* run locally, within either mode.

Covered services (postgres first; rest are future keys): postgres/db, frontend
DB, redis, embeddings, storage (fs/s3/garage), search, HA, arr, voice.

---

## Composition matrix

`bootstrap.sh` assembles the `-f` file list from the two knobs. Every overlay
is committed and reads its values from the manifest via compose
interpolation, except the houses overlay, which bootstrap renders last (see
*Houses* below).

| MODE | Postgres | Voice | `-f` files (in order) |
| ---- | -------- | ----- | --------------------- |
| prod | local | pocket (default) | `base.yml` `localdb.yml` `voice.yml` |
| prod | external | pocket | `base.yml` `external-postgres.yml` `voice.yml` |
| prod | either | external | same DB overlay, then `external-voice.yml` |
| prod | either | off | same DB overlay, no voice overlay |
| dev | either | any | same files as prod, then `dev.yml` |

Two opt-out overlays join any row: `ops.yml` (unless `TENANT_OPS=0`) and
`agent-tools.yml` (unless `AGENT_TOOLS=0`; see *Agent tools* below).
`https.yml` joins when `HTTPS_DOMAIN` is set (see *Built-in HTTPS* below).

`MODE=dev` appends `docker-compose.dev.yml` **after** the usual DB/voice overlays.
Set absolute `DEV_SOURCE_DIR` in the manifest; it must contain llm-bawt
`src/`, `pyproject.toml`, `uv.lock`, and `server.sh` on the Docker host.
The images still provide runtime tools; source/metadata is mounted. The app's
named venv volume retains synchronized dependencies; the bridge uses its image
venv so an image repin updates its curated bridge dependencies. `up` syncs the
app lockfile before startup; the bridge image already has an editable install
pointing at its mounted source. For later code-only pushes, `dev-reload`
reconciles app/bridge Compose config and restarts just those services. Set
`DEV_DEPS_CHANGED=1` when `uv.lock` changes; `vm-push` tracks the last
successfully synchronized lock hash so a failed sync is retried. The DB/Redis
volumes are untouched.

Optional HMR frontend: set absolute `DEV_FRONTEND_SOURCE_DIR` to a VM-local
bawthub `frontend/` directory and bootstrap also appends
`docker-compose.dev-frontend.yml`. The frontend is then built from that
checkout's `hot-reloading.Dockerfile` and runs Vite (HMR) + Hono with the
source mounted. `node_modules`, the Vite cache and fs uploads are named
volumes. It uses the same tenant database and settings, and `FRONTEND_PORT` maps to
Vite's 5173. Migrations come from the checkout. `dev-reload` leaves a running
dev frontend alone for code edits (HMR and Hono's tsx watch pick them up). With
`DEV_FRONTEND_CHANGED=1` (dependencies, Prisma schema/migrations or the
Dockerfile changed), or when the frontend is stopped, it rebuilds, syncs
`node_modules`, runs `prisma migrate deploy` and restarts it.
`DEV_RELOAD_PYTHON=0` skips the app/bridge restart for a frontend-only push.
Unset, the pinned frontend image is used as before.

Optional embeddings overlay precedes voice. Every overlay is committed. The core app, frontend, Pocket worker, CPU STT worker and voice API run from **immutable, digest-pinned GHCR images** by default; no local build is required. Test tenants may opt into images built on their own host instead (see *Local images* below). `ghcr.io/bawthub/app` is the standard llm-bawt image. Frontend publication now uses the single `ghcr.io/bawthub/frontend` package: an explicitly authorized release builds and smokes native amd64/arm64 images, publishes one index digest, and writes a release receipt **without deploying production**. Production deployment remains separately gated. The voice CI workflow publishes Pocket, voice-backend and cpu-stt for an exact canonical source SHA after green CI. The example manifest pins the canonical v0.1.108 frontend index digest, including the corrected browser recorder and proxy credential required by the bundled voice backend. Repin the frontend with the voice backend when upgrading from older manifests. Bootstrap still accepts legacy `tenant-frontend` digests so existing installations can migrate without losing their old pin. Never replace a pin with a tag or an unverified amd64-only image. Private packages require the tenant host's normal read-only registry access.

### Updating an install: `./bootstrap.sh update`

Most installs update by re-running `install.sh` (or `install.sh update`): it
plans only pins this repository has published in `tenant.env.example`, keeps
custom and commented-out (turned-off) pins, and calls `update --pins` below.
By hand, after `git pull`, apply the checkout's newer image pins:

```sh
./deploy/bootstrap.sh update                  # pins from deploy/tenant.env.example
./deploy/bootstrap.sh update --pins FILE      # explicit lines: KEY FROM TO (FROM - = absent)
```

Without `--pins` it plans every image pin whose example value differs from your
manifest, custom ones included; parts you turned off stay off. It refuses
unless each target is digest-pinned, each pin is a plain `KEY=value` line and
each FROM still matches the manifest, then backs the manifest up to `.update/` beside it (owner-only; the
backup holds your secrets), rewrites only those lines, and runs `up` (which
ends with `verify`). Every other byte of the manifest is kept. If `up` fails,
it restores the backup and runs `up` again. The installer replaces the
release's files before updating, so it sets `BAWTHUB_UPDATE_RECOVERY=caller`:
bootstrap then only restores the backup and exits `5`, and the installer puts
the previous release's files back and starts the previous pins with them (old
images never start with the new release's compose files).

Disk space: before the manifest changes, `update` logs free space where Docker
keeps images and estimates what the update needs (new compressed layers from
the registry × 3.5, plus 1 GB; a target already here, also as a bundle's
loopback copy, counts as downloaded). If there isn't room it stops with nothing
changed. Without registry access (an offline bundle) or a measurable image
store (Docker Desktop), this check is skipped.

`BAWTHUB_UPDATE_PRUNE=1`, which the installer sets, also removes images of
older releases: before the pull when short, and after a healthy update. It
removes only BawtHub images named in this manifest's own `.update/` backups and
receipts (releases this tenant ran or tried) and a bundle's loopback copies of
them. It keeps the running release, this update's targets, the release it
replaced, an image any container (running or stopped) uses, and anything
another installation pins. Other installations are the other manifests in the
same folder (they share `.update/`), those in the usual install folders, those
Compose containers point at, and every manifest bootstrap has run with on this
computer, which it lists in `~/.local/share/bawthub/manifests`
(`BAWTHUB_KNOWN_MANIFESTS` overrides the path). Run by hand without it,
`update` only lists the images it could remove, because an installation outside
those places would be missed. The restore copy of the manifest is written
before the pull, so a rollback is a rename and still works on a disk the pull
filled.

Stdout is one JSON receipt (also saved in `.update/`): the pins, the outcome,
and what is actually running afterwards (each service's image and health, and
the frontend's release identity). Exit codes: `0` current or updated; `3` the
update failed and the previous pins came back healthy; `4` the update failed
and recovery did not verify (run `verify`, inspect the logs); `1` refused with
nothing changed. Recovery restores image pins only: database migrations the new
release applied stay applied. So `up` first saves a copy of both databases in
`.update/databases/TENANT/` whenever it starts another release on existing data,
and keeps the newest two once that start succeeds. An external database
needs its own backups. When the disk has less room than the databases take, the
update stops before it changes or downloads anything and says how much it needs. See
[putting one back](../docs/INSTALL.md#put-back-a-copy-of-the-databases).

A bot living in a house that the update replaces stops it before anything is
downloaded, with the bot's name; have it move out first (`houses --check` asks
this and whether there is room for the database copies). A lock left by an update that was cut off is
taken over by the next one.
`IMAGE_SOURCE=local` tenants repin with `build-local.sh` instead.

### Updating from Settings (the update runner)

`up` (prod mode) also installs a small host update runner so the owner can
start an update from Settings › Updates: a per-user launchd agent on macOS, or
a systemd user path unit on Linux (with `loginctl enable-linger` so it runs
while you are logged out). Its state lives in `.update-runner/` beside the
manifest, which the frontend mounts at `/run/bawthub-update`. The app only
drops a file naming the release version into `requests/`; the runner
(`deploy/update-runner.sh`, copied to `.update-runner/runner.sh`) validates it,
runs that release's own `install.sh update` (a Git checkout runs its
`deploy/install.sh update`), and writes `status.json` with the outcome and the
bootstrap receipt. `update.log` there keeps the installer's output. Nothing
from the app is ever executed, and the runner reads no secrets.

Without launchd or a systemd user manager (running as root, say), `up` skips
it and Settings shows the update command instead. `UPDATE_RUNNER=0` removes it.

### CLI-only install (`--cli-only`)

`install.sh install --cli-only` (or menu choice 5 on a computer without an
install) puts only `bh` on another computer, connected to a BawtHub that runs
elsewhere. It needs git, curl and Node.js 20, never Docker. It downloads the
release into `BAWTHUB_DIR` as usual, writes the `bh` launcher, and runs
`bh connect`: the BawtHub address and a connection token (Settings → You → Account →
Connection tokens; `BAWTHUB_URL`/`BAWTHUB_TOKEN` for scripts) are checked, then
saved outside the checkout in `~/.config/bawthub/cli.env` (mode 600; the
token is sent only to the saved address). The target needs BawtHub sign-in on.
`bh chat`, `jobs` and `status` call that BawtHub's `/api/llm/*` proxy as the
token's owner. On the web API a token is good only for those routes and never
as an admin (`personalTokenRoute` in `server/lib/auth/runtime.ts`). Commands
that manage local services refuse with a plain message. `bh update` and
`bh uninstall` run the installer's CLI-only path; a signed install updates from
its signed release. Uninstall removes the launcher and saved connection, and
the folder only when the installer created it and it holds nothing else.
Revoking the token in Settings ends the CLI's access at its next request.

### Release bundles (no GitHub or registry login)

If you received a release bundle, copy the whole folder and run `bash bawthub-release/install.sh`
(the installer finds the bundle beside itself; `BAWTHUB_BUNDLE=<dir>` also
works). It verifies the checksums, then installs or updates the source in
`BAWTHUB_DIR` from the snapshot instead of git. It refuses when a file it
installed earlier was edited, removes files the newer release dropped, and
never touches settings, data or other untracked files. It then serves
`registry/` read-only on a random `127.0.0.1` port with Docker Hub's
`registry:2` (pulled anonymously by digest) for that run only.
`bootstrap.sh` keeps every manifest pin unchanged and, for that run, uses the
same name and digest from the loopback registry (`BAWTHUB_IMAGE_MIRROR`), so
Docker verifies the content against the published digest. Update / repair,
custom pins, turned-off parts and rollback behave as for a git install. Later
runs reuse the loaded images, so the installed `deploy/install.sh` repairs
offline; a normal git update resumes once a fetched release contains the
bundle's commit.

#### Signed releases

A public repository signs what it publishes through GitHub's built-in Sigstore
attestations; there are no signing keys to keep. The shared
`.github/actions/attest-release` step does nothing in a private repository
(on the organization's plan only a public one can attest), so private exports
and images are unchanged and unsigned.

- **Release folder.** A public repository publishes each release as GitHub
  release assets from the export workflow's `publish` job (manual dispatch on
  main for the tag's tenant-pin commit; `publish: none` is a dry run that keeps
  the signed folder as a run artifact). It runs on GitHub-hosted runners and
  carries no images (`make-release-bundle.sh --no-images`): download all six
  files into one folder and run `bash install.sh`. The installer accepts a
  folder without `registry/` only when it is signed, refuses any image pin in
  the signed source that is blank, not a digest, or not in the signed
  `published-pins`, and then pulls each image from ghcr.io by that digest.
  The private repository's image-carrying folder above is unchanged and
  unsigned.
- **What is signed.** The export attests every file `SHA256SUMS` lists
  (`install.sh`, `release.txt`, `source.tar`, `published-pins`) and writes the
  Sigstore bundle to `release.sigstore.json` in the folder. It also stamps the
  repository into the bundle's `install.sh` (`--signer`). That installer
  refuses to run without its folder, and before it changes anything it
  downloads a pinned `cosign` (checked against a pinned SHA-256) and checks
  that each of those files was attested by
  `https://github.com/<owner>/<repo>/.github/workflows/export-release-bundle.yml@refs/heads/main`.
  A missing or wrong signature, or any edited file (including a changed pin),
  stops the install with a plain message. Images then load only by the
  digests that the signed source pins, so Docker refuses any other content.
  Checking needs internet access to GitHub and Sigstore.
- **Images.** In a public repository the frontend (`publish-frontend.yml`,
  which builds the exported commit as is), voice (pocket-tts, voice-backend,
  cpu-stt) and moshi-server publish workflows attest each published digest to
  the registry. The app, agent-bridge, ops-worker and embed images come from
  llm-bawt's **Tenant app image** workflow dispatched with `packages: public`,
  which attests them the same way. The release's pins are the digests those
  runs printed, committed as the tag's tenant-pin commit.

To check a release yourself before running it, from the folder (`cosign`
v2.4 or newer; `gh` users can instead run
`gh attestation verify install.sh --bundle release.sigstore.json --repo bawthub/bawthub --signer-workflow bawthub/bawthub/.github/workflows/export-release-bundle.yml --source-ref refs/heads/main`
for each of the four files; without `--signer-workflow` and `--source-ref`,
`gh` accepts any workflow or branch in the repository):

```sh
for f in install.sh release.txt source.tar published-pins; do cosign verify-blob-attestation --new-bundle-format --bundle release.sigstore.json --type slsaprovenance1 --certificate-oidc-issuer https://token.actions.githubusercontent.com --certificate-identity https://github.com/bawthub/bawthub/.github/workflows/export-release-bundle.yml@refs/heads/main "$f" || echo "NOT VERIFIED: $f"; done
```

and an image: `gh attestation verify oci://ghcr.io/bawthub/public-frontend@sha256:<digest> --repo bawthub/bawthub --signer-workflow bawthub/bawthub/.github/workflows/publish-frontend.yml --source-ref refs/heads/main`
(the voice images are signed by `publish-tenant-voice.yml`, the Moshi server
and Whisper by `publish-gpu-image.yml`; the llm-bawt images by
`bawthub/llm-bawt/.github/workflows/publish-tenant-app.yml` on `refs/heads/master`,
checked with `--repo bawthub/llm-bawt`). A public release pins only
`ghcr.io/bawthub/public-*` images, built by those public workflows; the
private packages that older private releases pinned are never made public.

### Local images (test tenants only)

Waiting for a GitHub release is too slow for a test-tenant dev loop. `deploy/build-local.sh` builds the app (llm-bawt `Dockerfile.app-cpu`, or `Dockerfile.app` for refs before the rename) and frontend (`frontend/Dockerfile.vite`) on the tenant's own Docker host and prints the manifest lines:

```bash
deploy/build-local.sh                 # app, frontend and bridge from committed HEAD (git archive)
deploy/build-local.sh --worktree      # files git would commit, as on disk; tag gets -dirty-<context hash>
deploy/build-local.sh --only frontend --frontend-ref 6d0e1aa
deploy/build-local.sh --only bridge     # agent bridge from llm-bawt at --app-ref
deploy/build-local.sh --only embed      # optional builder target; needed when keeping memory embeddings
deploy/build-local.sh --only ops-worker # required when keeping TENANT_OPS=1 without a registry pin
```

Put `IMAGE_SOURCE=local` and the printed `APP_IMAGE_REF` / `TENANT_FRONTEND_IMAGE_REF` / `AGENT_BRIDGE_IMAGE_REF` in `tenant.env`, plus the printed `EMBED_IMAGE` and `OPS_WORKER_IMAGE_REF` where enabled. Run `./deploy/bootstrap.sh up` from the repository root. Build on the same Docker host used for setup. The rules:

- App, frontend, bridge and embed local tags are accepted only with `IMAGE_SOURCE=local` (the default is `published`) and must be `localhost/bawthub/<component>:<commit sha>[-dirty-<12 hex>]`. Bootstrap requires the images to exist locally rather than pulling their tags. The Ops worker instead uses its exact local `sha256:<id>`, as printed by the helper.
- Bootstrap checks the worker ID exists before starting services when Ops is enabled. Published refs mixed into a local manifest are still pulled if missing; a private digest left in the settings does not become available just because some of the images were built locally.
- `--worktree` never includes ignored files (`.env*`, generated public assets, dev symlinks); the dirty hash covers the exact build context.

A local tag names a commit, not a digest: it is reproducible only from that commit on that host. Never use `IMAGE_SOURCE=local` for a production tenant.

### CPU voice contract

`VOICE=pocket` explicitly sets `BAWTHUB_TTS_DEFAULT_PROVIDER=pocket`, loads Kyutai's public **non-cloning** English weights and matching published Alba state, caches both in the persistent `pocket-model-cache` volume and seeds `pocket:alba` into the tenant's own TtsVoice table. It needs neither a GPU, HF token, nor a cloning recording. Existing TtsVoice entries and stored provider overrides are preserved; existing bots' provider choices do not change. The backend and browser talk through the baked tenant frontend's same-origin `/api/v1/*` HTTP/WebSocket proxy. Bootstrap checks provider health, selectable Alba and a real preview WAV; an enabled but unusable Pocket path exits nonzero. A first model download can take several minutes and needs network access.

With `CPU_STT_IMAGE_REF` set to a published `ghcr.io/bawthub/cpu-stt@sha256:…`
digest (as in the new-tenant example), the same `VOICE=pocket` stack also runs local microphone dictation and
realtime call input. The isolated Vosk worker uses the Apache-2.0
`vosk-model-small-en-us-0.15` English model (39.2 MiB compressed). The image
carries no model: first start downloads it from alphacephei.com, verifies its
pinned SHA256 and caches it in the `cpu-stt-models` volume, so first boot needs
network access and a wrong checksum leaves the worker unready with a clear
error. It needs no GPU or provider key. One stream is admitted at a time; a busy/unready worker returns an
explicit error. Recognition publishes finalized utterance words, not speculative
partials, so expect later text and barge-in than word-streaming Moshi. It does
not claim equivalent accuracy, languages or latency.

The worker serves the existing MessagePack audio/word/pause/marker protocol at
24 kHz and converts internally to 16 kHz. A flush marker finalizes all earlier
audio before it echoes, retaining the last words when dictation stops. Health
is ready only after the model loads; bootstrap verifies STT and realtime
readiness through the same frontend proxy the browser uses. Real microphone
capture requires HTTPS (or localhost) and browser permission.

Existing manifests without `CPU_STT_IMAGE_REF` remain text-in/voice-out.

On Apple Silicon with macOS 13 or later and local Docker Desktop, set
`MAC_NATIVE_STT=1` in the tenant manifest with a compatible voice-backend image
and run Install / repair. The installer stages an arm64 uv environment, verifies
Kyutai's [1B English/French VAD checkpoint](https://huggingface.co/kyutai/stt-1b-en_fr-candle)
(CC BY 4.0, about 2.4 GB), and starts a user LaunchAgent listening only on
loopback. The Docker client reaches it at `host.docker.internal`. If the
worker is busy or unavailable when a call or dictation starts, the client uses
Vosk for that connection. It never switches recognizers mid-stream. If a new
worker fails to start, the installer restores the previous LaunchAgent.
Uninstall unloads the agent; a full wipe also removes its cached model files.

GPU Moshi remains the voice backend's default outside this CPU overlay.
`VOICE=external` retains the operator's existing voice API, and `VOICE=off`
omits voice; neither starts a CPU STT worker. No bot TTS choice is rewritten.
Do not call Pocket faster than Moshi: benchmarked meaningful-speech onset was
slower. Voice IDs backed by approved recordings remain optional in a separate
cloning-mode worker and must not be silently substituted for the published preset.

### Why base + localdb split (the depends_on gotcha)

llm-bawt's retired `docker-compose.prod.yml` was monolithic: postgres + `app.depends_on:
postgres` live in the same file. You cannot cleanly *remove* a service or a
`depends_on` edge via an override merge, so the hand snowflake just left the
local postgres running and unused (44h orphan on inst1).

Fix: **`base.yml` has no postgres and no `depends_on: postgres`.** The local
postgres service *and* the `app → postgres` dependency edge live only in
`localdb.yml`. External mode simply never includes `localdb.yml`, so there is no
orphan and no dangling dependency. `base.yml`'s DB host defaults to
`${LLM_BAWT_POSTGRES_HOST:-postgres}`, which `localdb.yml` satisfies and
`external-postgres.yml` overrides to the external host.

---

## Database separation and fresh schema initialization

The local overlay keeps **one PostgreSQL container** but uses two databases:
`LLM_BAWT_POSTGRES_DATABASE` (default `llm_bawt`) for the app and
`FRONTEND_POSTGRES_DATABASE` (default `bawthub_frontend`) for Prisma. Both use
`LLM_BAWT_POSTGRES_USER` as owner; bootstrap creates the missing frontend
DB after checking that the app DB contains no frontend tables. Before starting
the app, it checks that the connections resolve to different databases,
rejects frontend DBs with unmanaged/unbaselined tables, and runs
`prisma migrate deploy` against the frontend database from the **committed**
baseline. Reruns apply only pending migrations and preserve existing rows.
The migration includes pgvector HNSW indexes and the partial unique task
session index that Prisma cannot express in its schema.

Tables of removed models (`HISTORIC_FRONTEND_TABLES`) are accepted, so an old
install can update. When the database's history lists migrations the image does
not have, a newer release ran there: its extra tables are kept, and migrations are
skipped once this image's own are all applied, so a failed migration of the
newer release does not stop the older one. That failed migration may be half
applied and stays recorded; updating to it again needs it resolved first. The
check is the older image's own, so going back works only to a release that
already has it (v0.1.222 and older refuse a newer database).

Before skipping, the older image compares the database with its own expected
catalog and refuses to start, changing nothing, if the newer release removed or
retyped a table, column or enum value it needs, or added a column every new row
must fill. Constraints and indexes are not compared. So to keep an update
reversible, ship the release that stops using a table or column first and drop
it in a later one.

External PostgreSQL requires a **pre-created, dedicated** frontend database
and `EXTERNAL_FRONTEND_DATABASE_URL` with a user permitted to run the Prisma
migrations (including `CREATE EXTENSION vector`). The app connection comes
from `EXTERNAL_POSTGRES_{HOST,PORT,USER,PASSWORD,DATABASE}`. Bootstrap checks
both connections, including aliases pointing to the same database; it does not
create external databases. Only the `public` frontend schema is supported.

An old installation with frontend tables in the app DB, or frontend tables
without Prisma migration history, **fails before migration** with a
`TASK-1127` pointer. Do not attempt `db push` or mark an unknown schema as
migrated. Migrate existing data through the separately reviewed cutover in
TASK-1127; bootstrap deliberately never copies or drops it.

### `./bootstrap.sh migrate-db` (inventory only)

`migrate-db` reports what such an old installation holds and whether its rows
fit the migrated schema. It changes no database contents in either mode: all
reads run in read-only transactions, and in local mode it only starts the
PostgreSQL container (as `up` does first). It reports:

- the layout: `mixed` (frontend tables in the app DB), `db-push` (a frontend
  DB without Prisma history), `separated` or `fresh`;
- every source table as moved, historic (a removed model), app (left alone)
  or unknown, with row counts;
- each compatibility, data and dependency problem the cutover would refuse
  (type changes, dropped columns that still hold data, NULLs into NOT NULL,
  duplicate or orphan rows, sequence differences, new columns whose values
  would be computed per row, publications, views, triggers, foreign keys
  across the moved/not-moved boundary, and so on); a target constraint form
  it has no data check for blocks rather than passing unchecked;
- a verdict: `nothing-to-do`, `compatible` or `blocked`.

Copying old rows into a freshly migrated database is only equivalent to
migrating them in place if no migration transforms existing data. Every
migration therefore has an entry in `frontend/prisma/tenant-migration-audit.json`
pinning the sha256 of its `migration.sql` and a human classification,
`schema-additive`, `table-removal` (drops only whole tables of a removed
model, each listed in `HISTORIC_FRONTEND_TABLES`) or `transforming`. CI fails
until a new or edited migration is audited, and the inventory blocks on any
migration that is unaudited, changed since its audit, or `transforming`.

The expected schema is `frontend/prisma/tenant-expected-catalog.json`, baked
into the pinned frontend image next to its migrations. CI regenerates it from
a real `prisma migrate deploy` and fails on any difference (after changing a
migration: `DATABASE_URL=<empty DB> node scripts/check-tenant-migrations.mjs
--write-catalog`). The JSON report is saved, mode 0600, under
`${TENANT_STATE_DIR:-~/.local/share/bawthub/<tenant>}/` and records the
frontend image ref and the sha256 of the catalog and of the audit file. The cutover itself (`--apply`,
rollback) is TASK-1289 and is not implemented; `migrate-db` refuses options.

---

## The gotcha that broke the snowflake

Base compose sets DB values in inline `environment:`, which **beats
`env_file:`.** So an external DB password cannot be supplied via `.env` alone —
it must be set in the mode/external overlay's `environment:` (interpolated from
the manifest). `external-postgres.yml` does exactly that.

---

## Access and sign-in

A new install requires sign-in. `ACCESS` in `tenant.env` chooses the posture:

| `ACCESS` | Who gets in | App API (8642) and MCP (8001) ports |
|---|---|---|
| `signin` (default for a new install) | Only signed-in users. Visitors without a session get no user; identity headers (`Remote-User` and similar) are ignored. | This host's loopback only |
| `trusted-lan` | Anyone who can reach port 3000 picks a user (the earlier sessionless mode). Trusted networks only; never expose it publicly. | Every interface |

**First run.** After `up` finishes, it prints the sign-in address and a one-time
setup code from the frontend log:

```
bootstrap: sign-in: open https://hub.example.com/setup and enter setup code K7Q-2MX to create the owner account (it works once)
```

The address is `LLM_BAWT_PUBLIC_ORIGIN` when set (a TLS proxy), otherwise
`AGENT_ORIGIN`. Set one of them to the address people actually open, or
sign-in cookies will not match. If the code is lost before the owner exists,
restart the frontend (it prints a new code) or run the frontend's
`setup:reset` script.

**Existing tenants.** Bootstrap treats a tenant as existing when its secrets
directory holds an app or bridge secret, or Docker has any container or volume
labelled with its Compose project. With `ACCESS` unset and no recorded choice,
`up` and `dev-reload` refuse before changing anything and say how to choose;
read-only actions keep the sessionless behavior. Bootstrap records the choice
0600 as `.access` in the tenant secrets directory, so later runs keep it
without the setting. Moving a sessionless tenant to `signin` means everyone
signs in from then on: create the owner account with the printed setup code.

**Opt-outs.** Each is one setting:

| Setting | Effect |
|---|---|
| `ACCESS=trusted-lan` | The whole sessionless posture (above). |
| `PUBLISH_APP_PORTS=1` | Under `signin`, publish 8642 and 8001 on every interface. The app's own authentication still applies. |
| `BAWTHUB_IDENTITY_HEADERS=trusted` | Trust your sign-in proxy's identity header again; bootstrap warns. Also needs `BAWTHUB_IDENTITY_PROXY_SECRET` (32 or more characters), which the proxy must send as `X-BawtHub-Proxy-Secret`; without it an install, update or `up` stops before changing anything. `BAWTHUB_IDENTITY_HEADER` names the header (default `X-Forwarded-Email`). |
| `BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY=selected-subject` | Let visitors without a session pick a user; bootstrap warns. |
| `BAWTHUB_AUTH_URL` | Override the sign-in origin (a bare `http(s)://host[:port]`). |
| `BAWTHUB_ALLOWED_ORIGINS` | Other addresses people open BawtHub at, comma-separated (`http(s)://host[:port]`). Without sign-in, BawtHub refuses a domain name it isn't configured with, so a website can't reach it by pointing its own name at this machine. IP addresses, names without dots and local-only names (`.local`, `.lan`, `.internal`, `.home`) always work. |
| `BAWT_HOUSE_PREVIEW_GATE=off` | Leave house preview ports open instead of behind the sign-in gate (signed-in users otherwise open a preview through a one-use link from Campus); bootstrap warns. Nobody is signed in on an open preview, so it shows nothing personal. `trusted-lan` defaults to off. |
| `LLM_BAWT_API_AUTH_MODE=log` or `off` | Let callers without a key use the app API (8642). `log` records what enforcement would refuse; bootstrap warns. |
| `LLM_BAWT_MCP_AUTH_MODE=log` or `off` | The same for MCP (8001). |
| `PROBE_ALLOW_PORTS=<port>[,<port>…]` | Published ports that `verify`'s exposure probe skips (it warns that they are unprobed). For a port you publish yourself and secure some other way. |
| `LLM_BAWT_HOST_GUARD=report` or `off` | Accept any `Host` header on the app API. The sign-in host, loopback and the Compose name `app` are allowed by default; add names with `LLM_BAWT_ALLOWED_HOSTS` (comma-separated). |

Under `signin`, bootstrap sets the three app modes above to `enforce`; an
unknown value stops it, because the app would read it as `off`. The two auth
modes are only defaults while the app has no stored setting, so `verify` reads
the modes the running app applies and fails when one is weaker than `enforce`
without its opt-out (for example a setting left from an earlier `trusted-lan`
run). An opt-out turns that failure into a warning.

**Uploads.** Task images and motion recordings are kept on the
`frontend-storage` volume (`STORAGE_BACKEND=fs`, the default). `verify` writes,
reads back and deletes one small file there and fails if it can't.

**Exposure probe.** Once everything is ready, `verify` (and so `up`) calls
every port Compose publishes beyond loopback, from this host's LAN address
with no cookie or credential, sending each `Host` a client could use (the LAN
address, `localhost`, the Compose service name and the sign-in host). Each must
give its service's own authentication refusal: the frontend's `user_required`
401 (also with forged `Remote-User`-style headers), the app API's and MCP's
`missing_credentials` 401 (or the host guard's 421), and the house preview
gate's 401. WebSocket upgrades must be refused too. Anything else, such as a
200, a redirect, a 404, a 101 or no answer, fails `verify`, and so does a
published port the probe doesn't know. Only `/api/health`, the sign-in and setup
pages, static assets and the preview gate's one-use link are meant to answer
without a session. Under an opt-out above (`ACCESS=trusted-lan`, an app auth
mode, `BAWT_HOUSE_PREVIEW_GATE=off`), that service's finding is a warning.
`PROBE_ADDRESS` overrides the address it probes.

The frontend, houses and voice reach the app over the Compose network, so the
loopback binding does not affect them; `verify` probes the app on localhost.

### Built-in HTTPS

Passkeys and browser microphone access need a trusted HTTPS name away from
`localhost`. A first install on Linux or macOS gets a free name from the
BawtHub name service (`https://names.bawthub.net`) by default; a terminal
install asks first, and `install.sh install --no-managed-https` skips it. If
the service is full or unreachable, the HTTPS port is taken, or the
certificate does not arrive, the install still finishes over plain HTTP and
says how to try again: `install.sh configure --managed-https`. Under WSL the
free name needs mirrored networking, which the Windows installer
(`install.ps1`) turns on. If Linux doesn't see the PC's own network address,
or `install.sh` was run directly in WSL without `BAWTHUB_LAN_ADDRESS` set to
that address, the install skips the free name; turn on mirrored networking and
run `install.sh configure --managed-https`, or use your own domain below.
`BAWTHUB_LAN_NAME_API` points the installer at
another name service (empty turns the default off). The installer prints the
link, including port 8443 by default. The name stays the same as the host's private
Wi-Fi address changes. The host's user service refreshes DNS every five minutes
while logged in; Linux hosts that run unattended after reboot need a persistent
user manager. Your certificate key and all BawtHub traffic stay at your install.
Do not delete the owner-only `.lan-name` identity if you want to keep that name
and its passkeys. Some routers block public names pointing at private addresses;
check the router's DNS settings. A `.local` link is not a trusted substitute.
Managed names require an available enrollment service; use your own domain otherwise.

A tenant with a domain whose DNS host has an API can serve itself over HTTPS
with no proxy of its own. Turn it
on with the installer's **Change settings**, or with
`install.sh configure --https-domain hub.example.com --https-dns cloudflare --https-credentials FILE`.
The same settings can go straight into `tenant.env`:

| Setting | Meaning |
|---|---|
| `HTTPS_DOMAIN` | The name people open. Point its DNS record at this computer's LAN address. Unset or empty turns HTTPS off. |
| `HTTPS_DNS_PROVIDER` | The [acme.sh DNS hook](https://github.com/acmesh-official/acme.sh/wiki/dnsapi) for the domain's DNS host: `dns_cf` (Cloudflare), `dns_porkbun`, `dns_aws` (Route 53), … |
| `HTTPS_DNS_ENV_FILE` | The hook's API credentials as `KEY=VALUE` lines (for example `CF_Token=…`), owner-only `chmod 600`. Default: `https-dns.env` in the tenant secrets directory. |
| `HTTPS_PORT` | Published HTTPS port, default 443 (`configure --https-port`). Docker Desktop publishes ports below 1024 to other computers only with its "Allow privileged port mapping" setting; otherwise use 8443. Configure refuses a port another program already uses. |
| `HTTPS_ACME_SERVER`, `HTTPS_ACME_EMAIL` | The certificate authority (default `letsencrypt`) and an optional account email. |

With `HTTPS_DOMAIN` set, `up` adds `docker-compose.https.yml`:

- `https-acme` (acme.sh, digest-pinned) gets a certificate with a DNS-01
  challenge. Nothing has to be reachable from the internet. It installs the
  certificate for the proxy and renews it from its own cron. The credentials
  reach only this container and its state volume, never a log.
- `https-edge` (Traefik, digest-pinned) terminates TLS on `HTTPS_PORT` and
  forwards to the frontend. A renewal rewrites its watched config, so it
  serves the new certificate without a restart.

The address people open becomes `https://HTTPS_DOMAIN[:HTTPS_PORT]`.
`AGENT_ORIGIN`, the sign-in origin and the public origin follow it, and an
explicit one that disagrees stops `up`. The plain frontend port is then
published on `127.0.0.1` only, while `HTTPS_PORT` is published on every
interface: the host and router firewall decide who reaches it. `verify`
fetches `/api/health` from the HTTPS address (the name pinned to this
machine, certificate verified) and its exposure probe checks the HTTPS port
like the frontend's. Each name keeps its own certificate; after a name change
`https-acme` stops serving the old one and reports ready only once the new
name's certificate is installed. `down` does not need the DNS credentials. House previews keep their own plain-HTTP ports
unless `HOUSE_PREVIEW_ORIGIN_TEMPLATE` names TLS origins. Passkeys are bound
to the sign-in host, so passkeys added at an earlier address stop working;
the installer says so, and password sign-in keeps working. If the first
certificate is not issued, `up` stops and names `docker logs <tenant>-https-acme`.
The service retries every 30 minutes, which stays inside the CA's rate limits.
Unsetting `HTTPS_DOMAIN` removes both containers on the next `up` and keeps
their volumes.

`python3 deploy/compose/https/check_https.py` checks this overlay end to end
on a Docker host, against Let's Encrypt's Pebble test CA. It covers issuance,
a verified fetch, a restart without reissue, and a renewal served without a
restart. Then it removes everything it started.

**Generated database password.** A new install with a local database gets a
generated password, stored 0600 as `.postgres-password` in the tenant secrets
directory before PostgreSQL first starts. Back it up with the database. A
`LLM_BAWT_POSTGRES_PASSWORD` in the manifest still works and must match a
stored file. For an existing database whose password is in neither place, `up`
refuses with instructions; it never invents a replacement.

**Secrets in the manifest.** `up` runs the app image's secret checker over
`tenant.env` and warns about any secret value it finds, by line and setting
name only. Connect providers in the app (Settings → Models) instead of
writing API keys into the manifest.

## Houses

A default tenant runs `HOUSES=2` (`0` = none, at most 16) capped agent
containers, Compose services `house-h1`.. in the tenant project, on the pinned
agent-bridge image. A claude-code bot moves in or out with its `self_house`
tool, and an emptied house restarts itself; Campus shows them.

**`HOUSES` in the tenant manifest is the single desired-count input.** After
editing it, use the shared reconciliation path (including for a shrink to zero):

```bash
./deploy/bootstrap.sh houses          # plan only; no publication or mutation
./deploy/bootstrap.sh houses --apply  # explicitly apply the checked plan
```

Run these from the repository root with the same `TENANT_ENV` as the install.
`up` also invokes this driver with `--apply`, but first starts explicitly named
non-house core services and waits for their health. A fresh install initializes
the advertised pool to `{"houses":[]}` only if absent, before starting core;
the driver needs a healthy app for its app-side occupancy/reservation CLI.
**Pin an app image that includes the new house reconciliation runtime command**
before using this path; older app images cannot safely reconcile the pool.

Every action renders desired overlay and pool candidates into disposable
scratch. `config`, `verify`, and the default `houses` dry-run do not publish
them or create durable `.generated` output. The shared host driver receives
`HOUSES` through the environment and nonsecret JSON settings, and alone
publishes changed files to
`deploy/.generated/<TENANT_NAME>/{houses.compose.yml,houses.json}`. Its Compose
command always ends with the canonical published house overlay; app bind
mounts always refer to that canonical directory, never scratch. `HOUSES=0`
retains the app's pool mount and advertises an empty **configured** pool.

Lowering the count no longer leaves surplus houses running unmanaged. The
driver inventories exact tenant Compose labels, checks occupancy and
reservations, and reconciles named houses only. Unchanged houses are not
recreated or silently adopted despite configuration/ownership drift. Removal
is gated by the app's lease/occupancy checks and recorded in the durable
per-tenant reconciliation journal. If a shrink is blocked, resolve the
reported occupancy/reservations or identity/configuration drift and rerun the
plan; **do not bypass it with `docker rm -f`, `compose --remove-orphans`, or
manually edit the advertised pool.** Keep the journal for retry/recovery.

A house whose rendered definition changed (new image, mount or environment)
is replaced only when it is fully free: a tenant, live or pending work, or
another reconciliation's reservation refuses the whole apply. Move a tenant
out first (clear its bot's house), then rerun. Apply reserves the house, which
blocks new assignment, rechecks it under the reservation and holds it until
the replacement is healthy. Replacement runs before publication: the driver
records the old container's image and the interpolation values its definition
uses (in memory only), stops it gracefully, recreates it from the candidate
definition and waits for Docker health. On failure it re-renders the previous
definition with those recorded values, so the old image comes back even when
the tenant manifest already names the new one, and must reach the old
configuration hash. It then stops with `rolled back`, keeps the reservation
and publishes nothing. A house whose definition uses a value it cannot recover
from the running container is refused before anything stops.
The driver preserves the pool file's inode and checks HTTP, lease, and
container health before advertising changes.

- **Shared state:** houses mount the agent bridge's workspace and session
  volumes, so a moved bot keeps its worktrees and sessions. The root is
  read-only; a restart empties the container's scratch (`/tmp`, caches).
- **Memory:** `HOUSE_MEMORY` caps each house; default half this host's memory,
  clamped to 2–4 GiB. It is a ceiling, not a reservation. A bot running a
  BawtHub preview peaks near 3 GB, so give previews at least `3g`.
- **Previews:** each house runs its occupant's preview itself: the bot's
  newest BawtHub task worktree under `/home/bridge/dev/.worktrees`
  (`.wt-bawthub-<bot>-TASK-*`), or another checkout the bot names with
  `house-preview /home/bridge/dev/<worktree>/frontend`. The house installs
  from the lockfile (pnpm's store lives on the shared dev volume), generates
  the database client and starts that checkout's Vite + Hono; it brings the
  preview back after any restart, and an empty house serves a short
  no-preview page instead. The idle tenant uses about 3 GB and a preview's
  first Vite bundle about 3 GB more, so `HOUSE_PREVIEW=auto` (default) leaves
  this off on hosts under 6 GiB (the house port then serves nothing);
  `HOUSE_PREVIEW=on` or `off` forces it. The house's port: `h1` publishes
  `HOUSE_PREVIEW_PORT_BASE` (3101), `h2` the next. The origin is
  `AGENT_ORIGIN`'s scheme and host with that port. A preview never gets the
  tenant's own credentials. It has a database login of its own,
  `<frontend database>_preview`, which every `up` sets up: sign-in data is out
  of reach, installation-wide settings are read-only, and it writes only what
  the pages save (`frontend/scripts/tenant-db-preview-role.mjs` lists every
  table). It has no service token, so administrator actions that need one don't
  work in a preview. On an external database whose user may not create logins,
  `up` prints the login to create by hand.
  Browser cookies are not port-isolated, so on one host a preview and the main
  frontend can see each other's session cookie; treat a preview as trusted
  tenant code. Behind a TLS proxy, set `HOUSE_PREVIEW_ORIGIN_TEMPLATE`
  (`{id}`, `{port}`) and forward each name to its port.
- **Readiness:** `verify` waits for every house bridge to report healthy.

## Agent tools

Agent bots get a headless browser (`playwright-mcp`) and a web crawler
(`crawl4ai`), CPU only, from `docker-compose.agent-tools.yml`. They're on by
default; `AGENT_TOOLS=0` leaves both out, and a rerun removes this project's two
containers. `PLAYWRIGHT_MCP_IMAGE_REF` and `CRAWL4AI_IMAGE_REF` must be
digest-pinned upstream images (`tenant.env.example` carries tested pins).

- **Crawl4AI bearer:** derived from `LLM_BAWT_SECRET_KEY`. The app exports it
  at startup into two volumes (one for Crawl4AI, one read-only for the agent
  bridge and houses), so nobody sets it and it survives a repave. It never
  appears in the manifest or `config` output.
- **Network:** neither service publishes a port; agents reach them by service
  name on the tenant network.
- **Checking this install's UI:** with sign-in on, bots get a one-hour,
  non-admin session from `browser_check_session`; nothing to set up. On an
  install opened at `http://localhost:<port>`, the browser container forwards
  that port to the frontend, so the same address works there.
- **Skills:** Bots → Skills → Sources installs and updates skills from Git
  sources onto the `skill-sources` volume, independent of image releases. The
  app writes the effective tree to `/var/lib/bawthub/skill-sources/current`;
  the bridge, houses and the skill catalog read it (read-only outside the app).
  The images' product bundle at `/opt/bawthub/skills` fills in any skill no
  source provides and is the offline fallback.
- **Readiness:** `verify` waits for both tools to pass their healthchecks.

### Owner-authorized Tasks inspection (opt-in)

Off by default. Turn it on with `install.sh configure --bot-inspection on`
(or `BOT_INSPECTION=1` in the manifest); bootstrap then adds
`compose/docker-compose.inspection.yml`. It needs `ACCESS=signin` with sign-in
sessions on, and the installer refuses it otherwise. `--bot-inspection off`
removes the renderer on the next run. The overlay supports one app and one
frontend; do not use it with multi-replica or split app/MCP deployments.

`up` starts services from `deploy/.generated/<TENANT_NAME>/applied/<sha256>/houses.compose.yml`,
a durable copy of the desired house overlay named by its content, so the file
list Compose records on each container stays valid after bootstrap exits and a
failed later run never rewrites it. Old copies are small; delete directories no
running container's `com.docker.compose.project.config_files` label names.

With sign-in, agents are told the address people open (`LLM_BAWT_PUBLIC_ORIGIN`).
When only `BAWTHUB_AUTH_URL` is set, bootstrap uses it for both, so the address
agents are told and the one inspection renders match.

In **Settings → You → Account → Bot inspection**, the signed-in installation owner
can grant one installed bot 30 minutes of read-only Tasks inspection or revoke
it at any time. Ask that bot in a new signed-in chat turn to use
`inspect_bawthub_tasks`: the turn must be no more than five minutes old. The
result is a fixed phone or desktop screenshot of that bot's linked Tasks, not a
browser login or access to Chat, Settings, other origins, or writes. Revocation
stops new observations; it cannot retract screenshots already returned.

The overlay exports a separate ephemeral key from app to frontend, not through
the manifest. Its digest-pinned inspection renderer has no network and shares
only a dedicated socket with the frontend (read-only mount there), independent
of `AGENT_TOOLS`. It needs neither the key nor any login credentials. Do not
publish a port for the renderer or share either inspection volume with bots.

## GPU and optional services

The tenant bootstrap is CPU-only by default. `GPU=1` (with `VOICE=pocket` and
`MOSHI_IMAGE_REF=ghcr.io/bawthub/moshi-server@sha256:<digest>`) adds Moshi TTS
and STT on the host's NVIDIA GPU; it needs the NVIDIA Container Toolkit, a
CDI-enabled Docker (28.3 or newer) and an NVIDIA CDI spec (`nvidia-ctk cdi list`
shows `nvidia.com/gpu=all`), and bootstrap fails early without them. The workers
get the GPU through CDI because the older `driver: nvidia` request loses it
after any `systemctl daemon-reload`. Pocket stays the default TTS provider, Moshi
voices become selectable and Moshi STT replaces Vosk for microphone input. The
image has no model weights: first start fetches the pinned STT and TTS files
(about 6.6 GB), checks their SHA-256 and caches them in `moshi-models`; a
mismatch keeps the worker unhealthy with a clear error. Moshi TTS voices still
load from their upstream voice snapshot.

Without a local GPU, `MOSHI_TTS_URL=ws://<host>:<port>` (with `VOICE=pocket`, not
together with `GPU=1`) points the voice backend at a moshi-server already
running elsewhere, such as another machine's GPU. Its Moshi voices become
selectable beside Pocket, which stays the default; microphone input is unchanged.
The Docker host must reach that port, and the URL carries no credentials.

The stripped Moshi image does not distribute NVIDIA's `ptxas`. Enable `GPU=1`
only if you accept the NVIDIA CUDA EULA for local use. On first start, Moshi
retrieves the pinned CUDA assembler from NVIDIA's signed Ubuntu package
repository and caches only the assembler in `moshi-toolchain`. Both workers
reuse that cache on restart. First use requires HTTPS access to
`developer.download.nvidia.com`; the compiler is never part of the installer
bundle or image. See `/app/moshi-server.NOTICE` in the image.
`MODE=dev` requires a VM-local llm-bawt worktree. `EMBED_IMAGE` turns on
vector memory search with a CPU MiniLM sidecar: pin the
`ghcr.io/bawthub/embed@sha256:<digest>` that the llm-bawt "Tenant app image"
publish run reports (built from `Dockerfile.embed-cpu`, no model weights: first
boot downloads the pinned MiniLM revision, checks its SHA-256 and caches it in
the `embed-models` volume). Bootstrap rejects an unpinned `ghcr.io/bawthub/embed`
tag. Left unset, memory falls back to non-vector search.

`DOCCONV_IMAGE_REF` turns on the optional PDF converter for the `pdf_convert`
tool: pin the `ghcr.io/bawthub/public-docconv@sha256:<digest>` from the same publish
run (built from `Dockerfile.docconv-cpu`, about 2.5 GB with CPU torch and the
Docling models baked in, so it never downloads at run time). It is off by
default; left unset, `pdf_convert` answers that the converter isn't installed.
`DOCCONV_CPUS` (default 2) and `DOCCONV_MEM_LIMIT` (default 4g) bound it.

---

## File layout (target)

```
deploy/
  README.md                        # this contract
  bootstrap.sh                     # idempotent installer  [step 4]
  tenant.env.example               # the manifest          [DONE — step 1]
  compose/
    docker-compose.base.yml        # app + frontend + redis, DB host = var  [step 3]
    docker-compose.localdb.yml     # + pgvector postgres + app depends_on    [step 3]
    docker-compose.external-postgres.yml  # repoint app+frontend, no local pg [step 3]
    docker-compose.dev.yml         # source bind-mounts + bridges (llm-bawt)  [step 3]
    docker-compose.voice.yml       # published CPU worker + voice API + tenant frontend
    docker-compose.external-voice.yml  # point tenant frontend at an external voice API
    docker-compose.agent-tools.yml # CPU Playwright MCP + Crawl4AI for agents (AGENT_TOOLS)
  house_reconcile_host.py          # shared host driver for the HOUSES environment input
  .generated/<tenant>/             # published house overlay/pool + reconciliation journal (gitignored)
```

## bootstrap.sh sequence

The retired pgcrypto vault: older tenants kept provider keys in `vault.secrets`
under a `BAWTHUB_MASTER_KEY` (`.master-key` in the secrets directory).
Bootstrap no longer creates either; the app's encrypted credential store, keyed
by `LLM_BAWT_SECRET_KEY`, is the only provider-key store. When `up` finds a
legacy `.master-key` it points at `./bootstrap.sh import-vault`, which starts
local PostgreSQL if needed and runs the app image's one-shot
`python -m llm_bawt.vault_import` with the key mounted read-only. It prints
names and outcomes only, never overwrites a stored credential and is safe to
rerun. It never deletes the vault table or the key file; dropping them is a
separate, irreversible step to take only after a recorded backup.

1. Load **one** shell-compatible manifest (`TENANT_ENV`, or `deploy/tenant.env`),
   normalize to an absolute path for both shell and Compose `env_file`, and
   reject missing/placeholder settings and unsupported modes before startup.
2. Choose `TENANT_NAME` (default `bawthub`) as Compose project and container
   prefix; for concurrent tenants give each distinct published ports and
   separate manifests. Local DB credentials are URL-encoded for Prisma.
3. In `up`, validate Compose and pull images. Then provision the agent-runtime
   secrets in the tenant secrets directory (`deploy/` for the default tenant,
   `~/.config/bawthub/<TENANT_NAME>/` otherwise):
   `LLM_BAWT_SECRET_KEY` (adopted from the app-config volume when an earlier
   app start generated one, otherwise generated; a disagreeing key refuses to
   start because it would orphan stored credentials) and
   `BRIDGE_CLAUDE_TOKEN_SECRET` (shared by app and agent bridge). The access
   choice (`.access`) and, on a new install, the generated local DB password
   (`.postgres-password`) are recorded there first, right after Compose
   validation. Then start only local PostgreSQL (external DBs are
   pre-provisioned).
4. Before app/frontend startup, preflight distinct DBs and run committed Prisma
   migrations against the frontend DB. Initialize an absent advertised house
   pool to empty, start named non-house core services with health waiting, then
   apply the shared house reconciler. It alone publishes the desired pool.
5. Compute the `-f` list from the matrix above (DB, embeddings, voice). The
   app, tenant frontend and agent bridge (`AGENT_BRIDGE_IMAGE_REF`) require
   published `@sha256:` digests in every mode;
   `VOICE=pocket` also requires Pocket and voice-backend digests.
6. For `VOICE=pocket`, seed the published preset
   into the tenant's frontend DB without overwriting existing overrides.
7. Wait up to `VERIFY_TIMEOUT_SECONDS` (default 180s) for app and frontend
   health plus the voice probe (provider health, selectable Alba and a real
   preview WAV; or external voice API health) and a ready agent runtime
   (`/v1/setup/agent-runtime` answers `ready: true`, i.e. the agent bridge
   consumes commands). A failure exits nonzero.
8. Under `ACCESS=signin`, print the sign-in address and any pending one-time
   owner setup code.

### Connecting private GitHub repositories

On a tenant without GitHub App configuration, the GitHub card in `/setup` or
provider settings accepts a personal access token. Create a fine-grained token
limited to the repositories you want this tenant to use, with **Contents: Read**
for clone/fetch, or **Contents: Read and write** for pushing. Approve it for the
repository's organization when required. Token validation checks the account;
it cannot prove access to every repository. A rejected clone may mean the token
has expired, is awaiting organization approval, or lacks repository permissions.

The app encrypts the PAT in its credential store using the tenant's persistent
root key. The bridge obtains it on demand over the internal network; it is not
written to bridge files, Git remotes, or environment variables. The image-baked
helper is enabled automatically and only answers HTTPS requests for
`github.com`; GitHub SSH-style clone URLs are rewritten to HTTPS. No
manual `docker exec` or host-side Git setup is needed.

Deployments with configured GitHub Apps retain App/device OAuth and short-lived
installation tokens, including per-repository narrowing when requested.
Configured or broken App settings never fall back to a PAT. PATs themselves
cannot be narrowed per request: GitHub enforces the permissions selected when
the token was created. Never paste a token into a clone URL or shell command.

`config`, `verify`, `houses`, and `down` never generate an agent secret.
`down` stops and removes explicitly named services from the published overlay
(when present), retaining volumes and the project network; it is not a house
resize operation. Use `houses --apply` for count changes.
`config` can
print credentials; treat its output as secret. No images are rebuilt by
bootstrap. The example's app, agent-bridge and ops-worker digests come from llm-bawt
Tenant app image run 42430558928 (source
fa92936460cea0ed34766cd726e7ad23680d264e); repin them together. The frontend digest is
the v0.1.108 release (run 43801859062 attempt 1, source
c0d723ddaae386aa1ae6aab4a32e26011b52d2aa). The previous compatible v0.1.107 frontend
pin remains available for rollback:
`ghcr.io/bawthub/frontend@sha256:d52999e06383e194b98259d32fcdf1c8ee1fa128306d6193d8d7571efdceaa33`.
Pocket retains Tenant voice images run
39699527448 (source 4ef148c3548a14546c49518b7d26c73172206b95).
The voice-backend and cpu-stt digests come from Tenant voice images run
43757946293 (source 2059204af1c5a555622c153fb2c024871aeaef0e). All three workflows verify
linux/amd64 and linux/arm64 before publishing the multiarch manifests.
