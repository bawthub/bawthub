#!/usr/bin/env python3
"""Compatibility entry point for canonical product prompt seeding.

Usage: python scripts/seed-repos-prompts.py --url <llm-bawt-base-url>

New tenants receive all seven Repos templates through TenantSeeder.apply().
This explicit operator command calls the same registry seed implementation:
it seeds missing product defaults and advances proven default-managed rows,
never overwriting tenant overrides. It contains no separately maintained body.
"""

import argparse
import json
from collections.abc import Mapping
from urllib.request import Request, urlopen

REPOS_KEYS = tuple(
    f"repos.workspace.{action}"
    for action in (
        "commit_bot",
        "commit_turn",
        "commit_task",
        "commit_safe",
        "commit_aggregate",
        "find_owner",
        "review",
    )
)


def api(
    url: str, method: str = "GET", payload: Mapping[str, object] | None = None
) -> dict[str, object]:
    request = Request(
        url,
        method=method,
        headers={"Content-Type": "application/json"},
        data=None if payload is None else json.dumps(payload).encode(),
    )
    with urlopen(request, timeout=30) as response:
        return json.load(response)


def seed_and_verify(url: str) -> dict[str, object]:
    """Explicitly apply canonical defaults, then verify the seven exact globals."""
    base = url.rstrip("/")
    report = api(f"{base}/v1/prompts/seed-defaults", "POST")
    for key in REPOS_KEYS:
        saved = api(f"{base}/v1/prompts/{key}?scope_type=global&exact=true")
        if (
            saved.get("key") != key
            or saved.get("scope_type") != "global"
            or saved.get("scope_id") != "*"
            or not saved.get("body")
        ):
            raise RuntimeError(
                f"Canonical Repos template unavailable: {key}; upgrade llm-bawt "
                "to a release containing the Repos product defaults"
            )
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True, help="llm-bawt API base URL")
    args = parser.parse_args()
    report = seed_and_verify(args.url)
    print(f"Canonical product defaults applied: {report.get('created', 0)} created.")
    print("Verified all seven Repos templates; tenant overrides preserved.")


if __name__ == "__main__":
    main()
