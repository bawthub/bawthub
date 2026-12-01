"""DNS fixtures only: no LAN service, credentials or bot profiles are used."""

import unittest
from unittest.mock import patch

from house_reconcile_edge import DNS, request


class EdgeTests(unittest.TestCase):
    def setUp(self):
        self.config = {
            "answer": "192.0.2.2",
            "adguard": {"base_url": "http://dns.example.test"},
            "unifi": {"base_url": "https://router.example.test", "site": "fixture"},
        }
        self.rows = {"adguard": [], "unifi": []}
        self.calls = []
        self.owned = {}
        self.saves = []
        self.dns = DNS(
            self.config, self.owned, lambda: self.saves.append(True), self.transport
        )

    def transport(self, config, provider, method, path, payload):
        self.calls.append((provider, method, path, payload))
        if method == "GET":
            return self.rows[provider]
        if method == "DELETE":
            self.rows[provider] = [
                r for r in self.rows[provider] if r["_id"] != path.split("/")[-1]
            ]
            return None
        if path.endswith("/delete"):
            self.rows[provider] = [
                r for r in self.rows[provider] if r["domain"] != payload["domain"]
            ]
            return None
        row = dict(payload)
        if provider == "unifi":
            row["_id"] = "fixture-record-id"
        self.rows[provider].append(row)
        return row

    def test_plan_is_read_only_and_rerun_adopts(self):
        self.assertTrue(
            all(c["action"] == "create" for c in self.dns.plan(["h3.example.test"]))
        )
        self.assertTrue(all(c[1] == "GET" for c in self.calls))
        self.dns.ensure(["h3.example.test"])
        count = len([c for c in self.calls if c[1] == "POST"])
        self.dns.ensure(["h3.example.test"])
        self.assertEqual(len([c for c in self.calls if c[1] == "POST"]), count)
        self.assertEqual(
            self.owned["unifi"]["h3.example.test"]["id"], "fixture-record-id"
        )

    def test_conflict_on_second_provider_prevents_first_provider_write(self):
        self.rows["unifi"] = [
            {
                "key": "h3.example.test",
                "enabled": True,
                "value": "192.0.2.99",
                "record_type": "A",
            }
        ]
        with self.assertRaises(ValueError):
            self.dns.ensure(["h3.example.test"])
        self.assertTrue(all(c[1] == "GET" for c in self.calls))

    def test_adopted_dns_is_not_owned_and_is_never_removed(self):
        self.dns.ensure(["h1.example.test"])
        adopted = DNS(self.config, {}, lambda: None, self.transport)
        adopted.ensure(["h1.example.test"])
        adopted.remove_owned(set())
        self.assertEqual(len(self.rows["adguard"]), 1)
        self.assertEqual(len(self.rows["unifi"]), 1)

    def test_only_owned_records_are_removed_and_identity_drift_refuses(self):
        self.dns.ensure(["h3.example.test"])
        self.rows["unifi"][0]["_id"] = "replacement-id"
        with self.assertRaises(ValueError, msg="replacement is never deleted"):
            self.dns.remove_owned(set())
        self.assertEqual(self.rows["unifi"][0]["_id"], "replacement-id")
        self.rows["unifi"][0]["_id"] = "fixture-record-id"
        self.dns.remove_owned(set())
        self.assertEqual(self.rows, {"adguard": [], "unifi": []})

    def test_transport_failure_does_not_echo_secret_or_provider_body(self):
        config = {
            "unifi": {
                "base_url": "https://router.example.test",
                "api_key_env": "TEST_KEY",
            }
        }
        with (
            patch.dict("os.environ", {"TEST_KEY": "not-a-real-secret"}),
            patch(
                "house_reconcile_edge.build_opener",
                side_effect=OSError("not-a-real-secret"),
            ),
        ):
            with self.assertRaises(RuntimeError) as error:
                request(config, "unifi", "GET", "/fixture")
        self.assertNotIn("not-a-real-secret", str(error.exception))


if __name__ == "__main__":
    unittest.main()
