# Ops-owned health observations (TASK-1157)

The Hono system-health aggregator must not need Docker privileges to monitor
containers. `server/lib/opsHealth.ts` consumes a narrow internal API hosted by
llm-bawt's independent `ops-reconciler` service. It is **not** a Docker API proxy
and exposes no service actions.

This page covers how container checks get their data. For adding a monitor of any
kind, see [Monitors in the user guide](USER_GUIDE.md#monitors); the fields are defined
and validated in `frontend/src/lib/systemHealth.ts`.

## Contract and topology

`BAWTHUB_OPS_HEALTH_URL` is a server-only deployment address, defaulting to
`http://ops-reconciler:8650`. Both frontend services already join the
`llm-bawt_default` network. The ops port is not published on the host or routed
through Traefik. Ops lifecycle/deployment details live in llm-bawt's
`docs/OPERATIONS_RUNNER.md`.

| Endpoint | Purpose |
| --- | --- |
| `GET /health/live` | Process HTTP liveness, independent of Docker/DB/reconciliation |
| `GET /health/ready` | Cached DB, Docker, executor prerequisites, and actual reconciliation progress; 200 ready, 503 otherwise |
| `GET /v1/health/containers` | Cached sanitized container observations; 200 complete/fresh, 503 unavailable |
| `GET /v1/health/services` | Compose services with their instances (TASK-1169); 200 both halves fresh, 503 otherwise with `inventoryFresh`/`catalogFresh` |
| `GET /v1/health/services/{id}` | The same for one service |
| `GET /v1/health/changes/{seen}` | Long poll for a change version (TASK-2105); a change reruns the checks at once instead of at the next 60-second run |

Readiness returns `{status, checkedAt, checks:[{name,status,reason}]}`. Inventory
returns `{schemaVersion:1, checkedAt, status, reason, containers:[{name,state,
health,startedAt}]}`. Names are exact Docker names without a leading slash;
there are no caller-controlled Docker paths/commands, inspect objects, environment
variables, labels, mount paths, or logs in this contract.

`checkedAt` describes collection start, not response delivery. Hono rejects
observations older than 30 seconds, more than five seconds in the future, invalid
states/timestamps, duplicate names, invalid JSON, unsupported schema versions,
redirects, and bodies over 512 KiB. Requests have a five-second transport limit;
configured per-row timeouts may be shorter. One inventory request is shared
across all Docker checks in an aggregate. There is no direct-socket fallback.

Services return `{schemaVersion:1, fresh, inventoryFresh, catalogFresh,
inventoryObservedAt, catalogObservedAt, reason, services:[{id, project, service,
instances:[{instanceId, name, state, health, startedAt, restartCount}],
capabilities}]}`. Health checks use only the inventory half, so a 503 with a stale
catalog and `inventoryFresh:true` is still a usable observation; a stale
inventory is unavailable. Freshness is judged on `inventoryObservedAt`, never on
the older combined `observedAt`. Ids must be `<project>.<service>` and match
their parts; `instanceId` is 16 hex characters and unique; at most 256 services
and 2048 instances; `fresh` must equal both halves and agree with the HTTP code.

## Failure semantics

Health checks target Compose services (`kind:service`, target
`<project>.<service>`), so a recreate, scale or rename of the container doesn't
break the row. A service is **ok** when every instance is running and not
unhealthy or starting, **down** when none are (or it has no instances, or a fresh
inventory doesn't list it), and **degraded** with counts otherwise (`1/2
instances down`, `1/1 healthcheck starting`). `kind:docker` remains as a legacy
exact-container-name target, shown as "legacy container"; TASK-1173 removes it.

Existing `kind:docker` rows are upgraded once per database
(`upgradeLegacyDockerHealthChecks`, run when the checks are listed):

- an untouched shipped default becomes its service default with the same slug,
  name, group and criticality, and stays an untouched default;
- an edited row converts only when a fresh inventory has exactly one service
  with an instance of that exact name; its other fields are kept and a
  `health_check.converted` activity row records the change;
- no match, an ambiguous match, or an unavailable inventory leaves the row
  `kind:docker` and writes nothing; an unavailable pass runs again on a later list.

Writes are keyed on the read's `updatedAt`, so a concurrent edit wins.

An enabled service or Docker check implies a built-in critical `ops.health`
dependency row showing the ops readiness children plus the read path those
checks use (`ops.services`, `ops.observations`). When none are enabled, this
dependency is not added.

- A fresh successful inventory with a stopped/unhealthy/missing target reports
  that target **down**.
- Failed/stale/malformed observation reports the affected target **degraded**,
  explicitly `Service observation unavailable: ...` (or `Container ...` for a
  legacy row); absence of evidence is not evidence of an outage.
- Ops readiness independently reports the monitoring/execution capability
  failure. Hono also marks this dependency down if the inventory HTTP path is
  broken, even if the readiness endpoint claims success. A stopped reconciler
  does not hide otherwise fresh Docker observations.
- A new aggregate retries the failed observation; successful recovery clears the
  failure. No cached green is re-stamped as fresh.

## Limits

Only the ops containers mount the Docker socket. **Do not give it to the frontend or
Traefik to repair health**; fix the ops service instead.

Ops › Services reads `/v1/health/services` through Hono and links actions to the ops
catalog.
