#!/usr/bin/env bash
# is_pin_commit.sh COMMIT TAGGED — is COMMIT the installer pin of the release
# commit TAGGED: its direct single-parent child, changing only
# deploy/tenant.env.example? The one copy of that rule; run it in the repository.
#
# Exit: 0 yes, 1 no (the reason on stderr), 2 the commits can't be read.
set -uo pipefail

PIN=deploy/tenant.env.example
[ $# -eq 2 ] || { echo "usage: $0 COMMIT TAGGED" >&2; exit 2; }
repo() { git --no-replace-objects "$@"; }

commit="$(repo rev-parse -q --verify "$1^{commit}")" || { echo "cannot read commit $1" >&2; exit 2; }
tagged="$(repo rev-parse -q --verify "$2^{commit}")" || { echo "cannot read commit $2" >&2; exit 2; }
line="$(repo rev-list --parents -n 1 "$commit")" || { echo "cannot read the parents of $1" >&2; exit 2; }
[ "$line" = "$commit $tagged" ] || { echo "$1 is not the direct single-parent child of $2" >&2; exit 1; }
paths="$(repo diff-tree --no-commit-id --no-ext-diff --no-renames --ignore-submodules=none --name-only -r "$tagged" "$commit")" \
  || { echo "cannot compare $1 with $2" >&2; exit 2; }
[ "$paths" = "$PIN" ] || { echo "$1 changes more than $PIN since $2" >&2; exit 1; }
