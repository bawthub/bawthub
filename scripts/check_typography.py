#!/usr/bin/env python3
"""Enforce the UI type floor and inventory sizing escape hatches.

This is a source check, not a substitute for computed-style/layout tests. It
scans maintained source (including standalone HTML), not generated/vendor code,
docs, or test fixtures. The few exceptions are exact values at owned boundaries,
not per-directory ignores. Run from any directory; --json emits the inventory.
"""

import argparse
import json
import re
import subprocess
from pathlib import Path
from typing import TypedDict


class TypographyRecord(TypedDict):
    path: str
    line: int
    kind: str
    value: str
    error: str | None
    exception: str | None


class TypographyInventory(TypedDict):
    scanned_files: list[str]
    floor_px: int
    roles: list[str]
    records: list[TypographyRecord]
    errors: list[TypographyRecord]
    exceptions: list[TypographyRecord]


ROOT = Path(__file__).resolve().parents[1]
FLOOR = 12  # Default user floor; the central caption/S base may opt down to11.
MINIMUM_SELECTABLE_FLOOR = 11
ROLES = {
    "caption",
    "label",
    "body",
    "reading",
    "title",
    "subtitle",
    "heading",
    "display",
}
COLOR_VARS = {"primary", "secondary", "tertiary", "muted"}
AVATAR = "frontend/src/app/chat/BotAvatar.tsx"
CHAT = "frontend/src/app/chat/chatBubbleSize.ts"
CHAT_SIZES = {
    "12.5px",
    "13.5px",
    "14px",
    "14.5px",
    "15px",
    "15.5px",
    "16px",
    "16.5px",
    "17px",
    "17.5px",
    "18px",
    "19px",
}
AVATAR_SIZES = {
    "10px",
    "11px",
    "14px",
    "16px",
    "22px",
    "26px",
    "28px",
    "30px",
    "38px",
    "46px",
}
SIZE_UTILITY = re.compile(r"(?<![\w-])text-(\[[^\]\n]+\]|\([^\)\n]+\))")
DECL = re.compile(
    r"(?<![\w-])(?P<property>font-size|font|fontSize|headerFontSize|--text-[\w-]+)"
    r"\s*:\s*(?P<value>[^;\n{}]+)"
)
LENGTH_UNITS = r"px|rem|em|%|pt|pc|in|cm|mm|q|ch|ex|cap|ic|rlh|lh|(?:[sld]?v|cq)(?:w|h|min|max|i|b)"
LENGTH = re.compile(r"(?<![\w.-])(\d*\.?\d+)(" + LENGTH_UNITS + r")(?![\w-])")


def maintained(path: str) -> bool:
    if re.search(r"\.(test|spec|browser)\.[^/]+$", path) or any(
        part in path for part in ("/fixtures/", "/__tests__/", "/tests/")
    ):
        return False
    return (
        path.startswith(("frontend/src/", "frontend/server/"))
        and Path(path).suffix in {".ts", ".tsx", ".css", ".html", ".svg"}
    ) or path in {
        "frontend/index.html",
        "deploy/setup-wizard.html",
        "bawthub/main_websocket.py",
    }


def is_size(value: str) -> bool:
    return bool(
        re.match(
            r"(?:length:|[\d.]+(?:" + LENGTH_UNITS + r")|(?:calc|clamp|min|max)\()",
            value,
        )
        or re.search(r"--(?:tool-fs|diff-font-scale)", value)
    )


def px_value(number: str, unit: str) -> float | None:
    if unit == "px":
        return float(number)
    if unit == "rem":
        return float(number) * 16
    absolute_units = {
        "pt": 96 / 72,
        "pc": 16,
        "in": 96,
        "cm": 96 / 2.54,
        "mm": 96 / 25.4,
        "q": 96 / 101.6,
    }
    if unit in absolute_units:
        return float(number) * absolute_units[unit]
    return None


def scan(path: str, text: str) -> list[TypographyRecord]:
    records: list[TypographyRecord] = []
    # Preserve offsets while discarding CSS/block/HTML comments. Do not discard
    # // globally: URLs and quoted/template strings routinely contain it.
    text = re.sub(
        r"/\*[\s\S]*?\*/|<!--[\s\S]*?-->",
        lambda m: "".join("\n" if c == "\n" else " " for c in m[0]),
        text,
    )

    def record(
        match: re.Match[str],
        kind: str,
        value: str,
        error: str | None = None,
        exception: str | None = None,
    ) -> None:
        line = text.count("\n", 0, match.start()) + 1
        records.append(
            TypographyRecord(
                path=path,
                line=line,
                kind=kind,
                value=value,
                error=error,
                exception=exception,
            )
        )

    for m in SIZE_UTILITY.finditer(text):
        value = m[1][1:-1]
        if not is_size(value):
            continue  # arbitrary text colors are not sizes
        # The exceptions are restricted to the central size tables, before
        # their first `as const` / useChatBubbleSize function boundary.
        exception = None
        if (
            path == AVATAR
            and m.start() < text.index("} as const;")
            and value in AVATAR_SIZES
        ):
            exception = "decorative avatar glyph geometry"
        # The hero table is separate from LEGACY_SIZES.
        elif (
            path == AVATAR
            and re.search(r"hero: \{[^\n]*$", text[: m.start()])
            and value in {"28px", "46px"}
        ):
            exception = "decorative hero avatar glyph geometry"
        elif path == CHAT and m.start() < text.index(
            "export function useChatBubbleSize"
        ):
            match = re.fullmatch(
                r"max\(var\(--minimum-text-size,12px\),([\d.]+px)\)", value
            )
            if match and match[1] in CHAT_SIZES:
                exception = "central S/M/L/XL preference clamped to selected floor"
        record(
            m,
            "arbitrary_utility",
            value,
            None if exception else "use a named type role, not an arbitrary text size",
            exception,
        )

    for m in re.finditer(
        r"(?<![\w-])text-(caption|label|body|reading|title|subtitle|heading|display|xs|sm|base|lg|xl|[2-9]xl)(?![\w-])",
        text,
    ):
        avatar_geometry = path == AVATAR and m.start() < text.index("} as const;")
        error = (
            "use a floor-aware named role instead of a fixed small utility"
            if m[1] in {"xs", "sm"} and not avatar_geometry
            else None
        )
        record(m, "named_utility", m[1], error)

    for m in DECL.finditer(text):
        prop, value = m["property"], m["value"].strip().strip("\"'` ,")
        if prop.startswith("--text-"):
            name = prop.removeprefix("--text-")
            if name in COLOR_VARS or name.endswith("--line-height"):
                continue
        # Console property-map entries are strings, not sizing declarations.
        if prop == "font" and not LENGTH.search(value):
            continue
        if prop in {"fontSize", "headerFontSize"}:
            value = re.split(r'["\',}]', value, maxsplit=1)[0].strip()
        error = None
        exception = None
        if path.endswith("modelProviders.tsx") and value == "Math.round(size * 0.62)":
            exception = "aria-hidden provider icon wrapper, geometric SVG child"
        elif path.endswith("typography.css") and value.startswith(
            "calc(var(--text-caption) * var(--diff-font-scale, 1))"
        ):
            exception = "explicit diff-reader zoom (default >=12px)"
        elif path.endswith(
            "chat/viewport/scrollLockDiagnostics.ts"
        ) and value.startswith("14px"):
            exception = "developer console styling; log UI ignores incoming font sizes"
        else:
            lengths = LENGTH.findall(value)
            # max(caption, relative-size) prevents repeated markdown shrinking.
            # Raw 12–15px also bypasses the approved 16px preference in the SPA.
            guarded = (
                value.startswith("max(var(--text-caption),")
                or value.startswith("max(var(--minimum-text-size,")
                or bool(
                    re.match(r"var\(--text-(?:" + "|".join(ROLES) + r")(?:,|\))", value)
                )
            )
            threshold = 16 if path.startswith("frontend/src/") else FLOOR
            for n, unit in lengths:
                px = px_value(n, unit)
                relative_shrink = unit in {"em", "%"} and float(n) < (
                    1 if unit == "em" else 100
                )
                unbounded_unit = px is None and unit not in {"em", "%"}
                if (
                    (px is not None and px < threshold)
                    or relative_shrink
                    or unbounded_unit
                ):
                    if not guarded:
                        error = "sub-floor or compounding relative font size; use a floor-aware role or max(caption, size)"
            if (
                prop in {"fontSize", "headerFontSize"}
                and re.fullmatch(r"\d+(?:\.\d+)?", value)
                and float(value) < threshold
            ):
                error = "numeric font size bypasses the selected floor"
        record(m, "declaration", value, error, exception)
    # Central tool bases may reach the selectable11px minimum. text-tool adds
    # the actual user floor (default12); other arbitrary small CSS stays forbidden.
    if path == CHAT:
        for m in re.finditer(r'toolText:\s*"([\d.]+)px"', text):
            record(
                m,
                "chat_tool_setting",
                m[1] + "px",
                "tool setting below selectable11px floor"
                if float(m[1]) < MINIMUM_SELECTABLE_FLOOR
                else None,
            )
    return records


def inventory(root: Path = ROOT) -> TypographyInventory:
    paths = subprocess.check_output(
        [
            "git",
            "-C",
            str(root),
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
        ],
        text=True,
    ).split("\0")
    records: list[TypographyRecord] = []
    scanned: list[str] = []
    for path in sorted(set(p for p in paths if p and maintained(p))):
        full = root / path
        if not full.is_file():
            continue
        scanned.append(path)
        records.extend(scan(path, full.read_text()))
    return TypographyInventory(
        scanned_files=scanned,
        floor_px=FLOOR,
        roles=sorted(ROLES),
        records=records,
        errors=[r for r in records if r["error"]],
        exceptions=[r for r in records if r["exception"]],
    )


def main() -> bool:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    result = inventory()
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        for r in result["errors"]:
            print(f"{r['path']}:{r['line']}: {r['error']} ({r['value']})")
        print(
            f"Typography: {len(result['scanned_files'])} files; {len(result['errors'])} violations; "
            f"{len(result['exceptions'])} explicit exception sites; 12px ordinary UI floor."
        )
    return bool(result["errors"])


if __name__ == "__main__":
    raise SystemExit(main())
