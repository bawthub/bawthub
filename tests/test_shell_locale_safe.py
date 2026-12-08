"""Shell scripts must not put a non-ASCII byte right after an unbraced ``$var``.

macOS ships /bin/bash 3.2. Under a UTF-8 locale it reads the first byte of a
character such as "…" as part of the variable name, so ``"$name…"`` expands
``name\\xE2``; with ``set -u`` that aborts the script ("unbound variable").
Brace the variable instead: ``"${name}…"``.
"""

import re
import subprocess
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
UNBRACED_VAR_THEN_NON_ASCII = re.compile(rb"\$[A-Za-z_][A-Za-z0-9_]*[\x80-\xff]")
SHELL_SHEBANG = re.compile(rb"^#![^\n]*\b(ba|z|k|da)?sh\b")


def tracked_shell_scripts() -> list[Path]:
    names = subprocess.run(
        ["git", "ls-files", "-z"], cwd=REPO, check=True, capture_output=True
    ).stdout.split(b"\0")
    scripts = []
    for raw in names:
        if not raw:
            continue
        path = REPO / raw.decode()
        if not path.is_file():
            continue
        if path.suffix in {".sh", ".bash"}:
            scripts.append(path)
            continue
        with path.open("rb") as handle:
            if SHELL_SHEBANG.match(handle.readline(200)):
                scripts.append(path)
    return scripts


def violations(data: bytes) -> list[int]:
    return [
        data.count(b"\n", 0, m.start()) + 1
        for m in UNBRACED_VAR_THEN_NON_ASCII.finditer(data)
    ]


class ShellLocaleSafetyTest(unittest.TestCase):
    def test_pattern_flags_unbraced_and_allows_braced(self):
        self.assertEqual(violations('log "downloading $name…"\n'.encode()), [1])
        self.assertEqual(violations('x\nlog "$A_B1…"\n'.encode()), [2])
        self.assertEqual(violations('log "downloading ${name}…"\n'.encode()), [])
        self.assertEqual(violations('log "$name ok…"\n'.encode()), [])

    def test_tracked_shell_scripts_brace_vars_before_non_ascii(self):
        scripts = tracked_shell_scripts()
        self.assertTrue(any(p.name == "bootstrap.sh" for p in scripts))
        found = [
            f"{path.relative_to(REPO)}:{line}"
            for path in scripts
            for line in violations(path.read_bytes())
        ]
        self.assertEqual(
            found,
            [],
            "brace these as ${var} (bash 3.2 on macOS reads the byte into the name)",
        )


if __name__ == "__main__":
    unittest.main()
