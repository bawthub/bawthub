"""TASK-1062: prevent host/CI/container runtime declarations drifting apart."""

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class NodeRuntimeContractTests(unittest.TestCase):
    def test_supported_lts_pin(self):
        self.assertEqual((ROOT / ".node-version").read_text().strip(), "24.21.0")

    def test_production_uses_pinned_base(self):
        content = (ROOT / "frontend" / "Dockerfile.vite").read_text()
        base = re.search(r"^FROM (node:\S+)", content, re.MULTILINE)
        assert base is not None
        self.assertTrue(base.group(1).startswith("node:24.21.0-alpine@sha256:"))
        self.assertIn("npm install --global corepack@0.36.0", content)

    def test_ci_uses_repository_pin_and_explicit_corepack(self):
        content = (ROOT / ".github/workflows/contributor-ci.yml").read_text()
        setup_count = len(re.findall(r"uses: actions/setup-node@", content))
        self.assertGreater(setup_count, 0)
        self.assertEqual(
            content.count("node-version-file: .node-version"), setup_count
        )
        self.assertNotRegex(content, r"node-version:")
        self.assertEqual(
            len(re.findall(r"npm install (?:-g|--global)\b[^\n]*\bcorepack@0\.36\.0", content)),
            setup_count,
        )

    def test_package_declares_supported_major(self):
        package = json.loads((ROOT / "frontend/package.json").read_text())
        self.assertEqual(package["engines"]["node"], ">=24.21.0 <25")
        self.assertTrue(package["packageManager"].startswith("pnpm@10.32.1+"))


if __name__ == "__main__":
    unittest.main()
