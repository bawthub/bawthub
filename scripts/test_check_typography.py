"""Regression coverage for the app-wide typography guard and bounded exceptions."""

import re
import unittest

from check_typography import (
    AVATAR,
    CHAT,
    ROOT,
    TypographyRecord,
    inventory,
    maintained,
    scan,
)


class TypographyCheckTests(unittest.TestCase):
    def errors(
        self, text: str, path: str = "frontend/src/app/example.tsx"
    ) -> list[TypographyRecord]:
        return [r for r in scan(path, text) if r["error"]]

    def test_arbitrary_sizes_rejected_even_above_floor_and_in_variants(self):
        for size in (
            "11px",
            "16px",
            ".5rem",
            ".9em",
            "80%",
            "8pt",
            "1vw",
            "2cqi",
            "length:var(--local)",
            "calc(1rem*2)",
            "clamp(1rem,2vw,3rem)",
        ):
            with self.subTest(size=size):
                self.assertTrue(self.errors(f'<div className="md:text-[{size}]" />'))

    def test_text_colors_and_non_size_utilities_are_not_sizes(self):
        self.assertFalse(
            self.errors(
                '<div className="text-[var(--text-secondary)] text-[#fff] text-center text-balance text-caption" />'
            )
        )

    def test_all_named_roles_accepted(self):
        self.assertFalse(
            self.errors(
                '"text-caption text-label text-body text-reading text-title text-subtitle text-heading text-display"'
            )
        )

    def test_css_and_library_subfloor_values_rejected(self):
        for declaration in (
            "font-size: 11px;",
            "font-size:.6875rem;",
            "font-size:.9em;",
            "font-size:80%;",
            "font: bold 8px/1.5 mono;",
            'fontSize: "11px",',
            'headerFontSize: "11px",',
            "fontSize: 9,",
            "--text-tiny: 0.5rem;",
        ):
            with self.subTest(declaration=declaration):
                self.assertTrue(self.errors(declaration))

    def test_compounding_relative_markdown_sizes_require_explicit_floor(self):
        self.assertFalse(self.errors("font-size: max(var(--text-caption), .85em);"))
        self.assertTrue(self.errors("font-size: .85em;"))

    def test_saved_16px_floor_cannot_be_bypassed_by_legacy_or_raw_small_sizes(self):
        for source in (
            '"text-xs"',
            '"text-sm"',
            "font-size:12px;",
            'fontSize: "14px",',
            "headerFontSize: 15,",
        ):
            with self.subTest(source=source):
                self.assertTrue(self.errors(source))
        self.assertFalse(self.errors("font-size:12px;", "deploy/setup-wizard.html"))
        self.assertFalse(self.errors("font-size:16px;"))

    def test_floor_guard_uses_exact_role_names(self):
        self.assertTrue(self.errors("font-size:var(--text-caption-tiny,8px);"))
        self.assertFalse(self.errors("font-size:var(--text-caption,12px);"))

    def test_alternate_units_cannot_sneak_under_floor(self):
        for source in (
            "font-size:8pt;",
            "font-size:.1in;",
            "font-size:1vw;",
            "font-size:1ch;",
        ):
            with self.subTest(source=source):
                self.assertTrue(self.errors(source))
        self.assertFalse(self.errors("font-size:max(var(--text-caption),1vw);"))

    def test_avatar_small_utility_exception_stays_inside_geometry_table(self):
        fixture = (
            'xs: { letter: "text-sm" } as const;\n<div className="text-sm">label</div>'
        )
        self.assertEqual(len(self.errors(fixture, AVATAR)), 1)

    def test_comments_ignored(self):
        self.assertFalse(
            self.errors("/* text-[8px] font-size:8px; */ <!-- text-[9px] -->")
        )

    def test_avatar_exception_is_not_a_whole_file_exemption(self):
        fixture = 'xs: { letter: "text-[10px]" } as const;\n<div className="text-[10px]">label</div>'
        rows = scan(AVATAR, fixture)
        self.assertEqual(len([r for r in rows if r["exception"]]), 1)
        self.assertEqual(len([r for r in rows if r["error"]]), 1)

    def test_chat_exception_rejects_subfloor_and_new_arbitrary_values(self):
        fixture = 'userBody: "text-[max(var(--minimum-text-size,12px),14px)] text-[8px] text-[21px]"; export function useChatBubbleSize() {}'
        rows = scan(CHAT, fixture)
        self.assertEqual(len([r for r in rows if r["exception"]]), 1)
        self.assertEqual(len([r for r in rows if r["error"]]), 2)
        self.assertTrue(
            self.errors(
                'toolText: "10.5px"; export function useChatBubbleSize() {}', CHAT
            )
        )
        self.assertFalse(
            self.errors(
                'toolText: "11px"; export function useChatBubbleSize() {}', CHAT
            )
        )
        self.assertTrue(self.errors("font-size:11px;"))

    def test_source_coverage_includes_standalone_and_new_production_files(self):
        for path in (
            "frontend/src/app/new/page.tsx",
            "frontend/src/app/new/style.css",
            "frontend/src/lib/new.ts",
            "deploy/setup-wizard.html",
            "bawthub/main_websocket.py",
            "frontend/index.html",
        ):
            self.assertTrue(maintained(path), path)
        for path in (
            "frontend/src/new.test.tsx",
            "frontend/src/new.browser.tsx",
            "frontend/node_modules/a.ts",
            "frontend/dist/a.js",
            "docs/design.md",
        ):
            self.assertFalse(maintained(path), path)

    def test_theme_roles_have_readable_defaults_and_relative_scale(self):
        css = (ROOT / "frontend/src/app/typography.css").read_text()
        for role, px in [
            ("caption", 11),
            ("label", 13),
            ("body", 14),
            ("reading", 16),
            ("title", 18),
            ("subtitle", 20),
            ("heading", 24),
            ("display", 32),
        ]:
            self.assertRegex(
                css,
                rf"--text-{role}: max\(var\(--minimum-text-size, 12px\), {px}px, [\d.]+rem\)",
            )
        # A retained .75rem base would silently defeat an explicit11px choice.
        self.assertIn(
            "--text-caption: max(var(--minimum-text-size, 12px), 11px, 0.6875rem)",
            css,
        )
        self.assertIn("var(--diff-font-scale, 1)", css)
        self.assertIn(
            "max(var(--text-caption), var(--tool-fs, var(--text-caption)))", css
        )

    def test_chat_and_browser_exceptions_keep_their_controls(self):
        chat = (ROOT / CHAT).read_text()
        self.assertEqual(
            re.findall(r'toolText: "([\d.]+)px"', chat), ["11", "12", "13.5", "15"]
        )
        self.assertIn('userBody: "text-[max(var(--minimum-text-size,12px),14px)]', chat)
        self.assertIn('userBody: "text-[max(var(--minimum-text-size,12px),17px)]', chat)
        css = (ROOT / "frontend/src/app/globals.css").read_text()
        self.assertIn("@supports (-webkit-touch-callout: none)", css)
        self.assertIn("@media (pointer: coarse)", css)
        self.assertIn("font-size: 16px;", css)
        self.assertIn(
            "MIN_DIFF_FONT_SCALE = 0.5",
            (ROOT / "frontend/src/app/diffs/useDiffViewPrefs.ts").read_text(),
        )

    def test_complete_current_inventory_has_zero_violations(self):
        result = inventory()
        self.assertGreater(len(result["scanned_files"]), 1000)
        self.assertFalse(result["errors"], result["errors"])


if __name__ == "__main__":
    unittest.main()
