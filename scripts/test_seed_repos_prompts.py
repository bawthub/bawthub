"""Canonical Repos seeding contract, with no network or database writes."""

import importlib.util
import unittest
from collections.abc import Mapping
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "repos_prompt_seed", Path(__file__).with_name("seed-repos-prompts.py")
)
assert spec is not None and spec.loader is not None
seed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(seed)


class ReposPromptSeedTests(unittest.TestCase):
    def test_only_canonical_seed_writes_and_all_seven_globals_are_verified(self):
        calls: list[tuple[str, str, Mapping[str, object] | None]] = []

        def fake_api(
            url: str, method: str = "GET", payload: Mapping[str, object] | None = None
        ) -> dict[str, object]:
            calls.append((url, method, payload))
            if method == "POST":
                return {"created": 7}
            key = url.split("/v1/prompts/")[1].split("?")[0]
            return {
                "key": key,
                "scope_type": "global",
                "scope_id": "*",
                "body": "canonical fixture",
            }

        with patch.object(seed, "api", fake_api):
            report = seed.seed_and_verify("https://fixture.example.test/")
        self.assertEqual(report, {"created": 7})
        self.assertEqual(len(seed.REPOS_KEYS), 7)
        self.assertEqual(len(calls), 8)
        self.assertEqual(
            calls[0],
            ("https://fixture.example.test/v1/prompts/seed-defaults", "POST", None),
        )
        self.assertTrue(
            all(method == "GET" and payload is None for _, method, payload in calls[1:])
        )
        self.assertTrue(
            all(
                url.endswith("?scope_type=global&exact=true") for url, _, _ in calls[1:]
            )
        )

    def test_customized_body_is_not_replaced_or_compared_to_a_duplicate(self):
        def fake_api(
            url: str, method: str = "GET", payload: Mapping[str, object] | None = None
        ) -> dict[str, object]:
            if method == "POST":
                return {"created": 0}
            key = url.split("/v1/prompts/")[1].split("?")[0]
            return {
                "key": key,
                "scope_type": "global",
                "scope_id": "*",
                "body": "tenant customization",
            }

        with patch.object(seed, "api", fake_api):
            self.assertEqual(
                seed.seed_and_verify("https://fixture.example.test"), {"created": 0}
            )

    def test_bad_scope_or_missing_body_fails_readback(self):
        for changes in (
            {"body": ""},
            {"scope_type": "bot"},
            {"scope_id": "fixture-bot"},
            {"key": "wrong"},
        ):
            with self.subTest(changes=changes):
                first = seed.REPOS_KEYS[0]
                response = {
                    "key": first,
                    "body": "body",
                    "scope_type": "global",
                    "scope_id": "*",
                    **changes,
                }
                with patch.object(seed, "api", side_effect=[{"created": 0}, response]):
                    with self.assertRaisesRegex(RuntimeError, "upgrade llm-bawt"):
                        seed.seed_and_verify("https://fixture.example.test")

    def test_script_contains_no_authored_prompt_bodies(self):
        self.assertFalse(hasattr(seed, "templates"))
        self.assertFalse(hasattr(seed, "ACTIONS"))
        self.assertFalse(hasattr(seed, "COMMIT"))
        self.assertFalse(hasattr(seed, "INVESTIGATE"))


if __name__ == "__main__":
    unittest.main()
