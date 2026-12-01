#!/bin/sh
# Frontend container entrypoint. Tenant bootstrap provisions its isolated DB
# and runs committed Prisma migrations BEFORE starting the app or frontend.
# The old opt-in db push was unsafe against a shared database and continued on
# errors. Reject it explicitly instead of silently starting a broken tenant.
set -eu

if [ "${PRISMA_DB_PUSH:-0}" = "1" ]; then
  echo "[entrypoint] PRISMA_DB_PUSH is unsupported for tenants; use deploy/bootstrap.sh (preflight + prisma migrate deploy)" >&2
  exit 1
fi

exec "$@"
