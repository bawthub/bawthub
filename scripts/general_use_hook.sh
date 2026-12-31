#!/bin/sh
# TASK-2441: run the gate's general-use scan (noPersonNameLiterals.test.ts) on
# the given files, as the index has them, not the working copy, so a partial or
# private-index commit is judged by what it will actually contain.
set -eu
cd "$(git rev-parse --show-toplevel)"
snap=$(mktemp -d)
trap 'rm -rf "$snap"' EXIT INT TERM
mkdir -p "$snap/frontend/src" "$snap/frontend/server"
git checkout-index --prefix="$snap/" -- "$@"
cd frontend
GENERAL_USE_FRONTEND_ROOT="$snap/frontend" node --import=tsx --test --test-reporter=dot \
    src/lib/noPersonNameLiterals.test.ts
