#!/bin/sh
# TASK-2441: run the gate's general-use scan (noPersonNameLiterals.test.ts)
# at commit time against the index, not the working copy, so a partial or
# private-index commit is judged by what it will actually contain.
set -eu
top=$(git rev-parse --show-toplevel)
snap=$(mktemp -d)
trap 'rm -rf "$snap"' EXIT INT TERM
git -C "$top" ls-files -z -- frontend/src frontend/server |
    git -C "$top" checkout-index -z --stdin --prefix="$snap/"
cd "$top/frontend"
GENERAL_USE_FRONTEND_ROOT="$snap/frontend" node --import=tsx --test --test-reporter=dot \
    src/lib/noPersonNameLiterals.test.ts
