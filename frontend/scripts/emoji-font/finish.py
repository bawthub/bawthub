# pyright: reportMissingImports=false
# build.sh installs fontTools in its own venv.
"""Turns nanoemoji's raw font into the two files the site ships, plus their CSS.

    finish.py raw.ttf emoji-data.txt <frontend/src>

Text must stay text: plain ❤ ☀ ✔, digits, # © ™ and arrows keep the text font, and only
the emoji form (the character followed by U+FE0F) gets a drawing. Browsers need that said
in two ways:

- twemoji.woff2 lists those forms in the font's variation table, and sits after the text font.
- Safari hands emoji to Apple's font before looking past the text font, and refuses any emoji
  with U+FE0F from a font that has a variation table. twemoji-safari.woff2 has no table and sits
  first, behind "BawtHub Symbols", which gives plain symbols to the Mac font that draws
  them today. Digits, arrows, ©, ® and ™ come from Apple's text font, which can't be named
  in CSS, so Safari keeps Apple's drawing for their emoji forms (keycaps, ▶️, ↗️ …).
  Safari also takes line height from the first font named. "BawtHub Line" and "BawtHub Line Mono"
  go first and draw nothing: they only carry the text font's height, so lines keep their size.
"""

import pathlib
import re
import sys
from collections.abc import Iterable
from typing import Any

from fontTools.fontBuilder import FontBuilder
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables import otTables
from fontTools.ttLib.tables._c_m_a_p import CmapSubtable
from fontTools.ttLib.tables._g_l_y_f import Glyph

VS16 = 0xFE0F
ROOK = 0x2656  # our own drawing for the emoji form of ♖
# Safari's fonts for plain symbols, each with the ones it draws there today.
SAFARI_SYMBOLS = {
    "HiraginoSans-W4": "25aa 25ab 25fb 25fc 2600 2601 2602 2603 260e 261d 2668 267b 2b05 2b06 2b07 3030 303d 3297 3299"
    " 24c2 1f170 1f171 1f17e 1f17f 1f202 1f237",
    "STIXTwoMath-Regular": "23ed 23ee 23ef 23f1 23f2 23f8 23f9 23fa 26c8 26cf 26d1 26d3 26e9 26f0 26f1 26f4 26f7 26f8 26f9"
    " 2934 2935",
    "AppleSymbols": "2139 26a7 2640 2642",
    "HelveticaNeue": "203c 2049 2639",
    "Menlo-Regular": "263a 2195 262f 21a9 21aa 2328 2604 2611 2618 2620 2622 2623 2626 262a 262e 2638 2656 265f 267e 2692 2694"
    " 2695 2696 2697 2699 269b 269c 26b0 26b1 2709 23cf 2660 2663 2665 2666 26a0"
    " 2702 270c 270d 270f 2712 2714 2716 271d 2721 2733 2734 2744 2747 2763 2764 27a1 2708",
}
SAFARI_TEXT_FONT = {
    int(c, 16)
    for c in "23 2a 30 31 32 33 34 35 36 37 38 39 a9 ae 2122 2194 2196 2197 2198 2199 25b6 25c0".split()
}


def emoji_properties(path: str) -> dict[str, set[int]]:
    props: dict[str, set[int]] = {}
    for line in open(path, encoding="utf-8"):
        m = re.match(r"([0-9A-F]+)(?:\.\.([0-9A-F]+))?\s*;\s*(\w+)", line)
        if m:
            props.setdefault(m[3], set()).update(
                range(int(m[1], 16), int(m[2] or m[1], 16) + 1)
            )
    return props


def subtable(fmt: int, encoding: int, chars: dict[int, str]) -> Any:
    table = CmapSubtable.newSubtable(fmt)
    table.platformID, table.platEncID, table.language = 3, encoding, 0
    table.cmap = chars
    return table


def save(
    raw: str,
    nominal: dict[int, str],
    variants: dict[int, str] | None,
    out: pathlib.Path,
) -> None:
    font = TTFont(raw)
    # A browser wants every character of an emoji in the font, U+FE0F included.
    font.getGlyphOrder()
    font["glyf"]["vs16"] = Glyph()
    font["hmtx"]["vs16"] = (0, 0)
    chars = {**nominal, VS16: "vs16"}
    font["cmap"].tables = [
        subtable(4, 1, {c: g for c, g in chars.items() if c < 0x10000}),
        subtable(12, 10, chars),
    ]
    if variants:
        table = CmapSubtable.newSubtable(14)
        table.platformID, table.platEncID, table.language, table.cmap = 0, 5, 0, {}
        table.uvsDict = {VS16: sorted(variants.items())}
        font["cmap"].tables.insert(0, table)
    else:
        drop_vs16_first(font)
    font["post"].formatType = 3
    font.flavor = "woff2"
    font.save(out)


def drop_vs16_first(font: Any) -> None:
    """Without the table, the shaper sees U+FE0F as a glyph: take it out before joining sequences."""
    gsub = font["GSUB"].table
    lookup = otTables.Lookup()
    lookup.LookupType, lookup.LookupFlag, lookup.SubTable = 4, 0, []
    bases = sorted(set(font.getBestCmap().values()) - {"vs16"}, key=font.getGlyphID)
    sub = otTables.LigatureSubst()
    sub.ligatures = {}
    for base in bases:
        ligature = otTables.Ligature()
        ligature.Component, ligature.LigGlyph, ligature.CompCount = ["vs16"], base, 2
        sub.ligatures[base] = [ligature]
    lookup.SubTable.append(sub)
    lookup.SubTableCount = 1
    gsub.LookupList.Lookup.insert(0, lookup)
    gsub.LookupList.LookupCount = len(gsub.LookupList.Lookup)
    for record in gsub.FeatureList.FeatureRecord:
        record.Feature.LookupListIndex = [0] + [
            i + 1 for i in record.Feature.LookupListIndex
        ]
        record.Feature.LookupCount = len(record.Feature.LookupListIndex)


def save_line_font(out: pathlib.Path) -> None:
    """An empty font as tall as Apple's text font (its hhea and OS/2 numbers, 2048 units)."""
    font = FontBuilder(2048, isTTF=True)
    font.setupGlyphOrder([".notdef", "space"])
    font.setupCharacterMap({0x20: "space"})
    font.setupGlyf({".notdef": Glyph(), "space": Glyph()})
    font.setupHorizontalMetrics({".notdef": (0, 0), "space": (420, 0)})
    font.setupHorizontalHeader(ascent=1980, descent=-432)
    font.setupOS2(
        sTypoAscender=1980,
        sTypoDescender=-432,
        usWinAscent=1980,
        usWinDescent=432,
        sxHeight=1040,
        sCapHeight=1443,
    )
    font.setupNameTable({"familyName": "BawtHub Line", "styleName": "Regular"})
    font.setupPost(keepGlyphNames=False)
    font.font.flavor = "woff2"
    font.save(out)


def unicode_range(chars: Iterable[int]) -> str:
    runs: list[list[int]] = []
    for c in sorted(chars):
        if runs and c == runs[-1][1] + 1:
            runs[-1][1] = c
        else:
            runs.append([c, c])
    return ", ".join(f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in runs)


def main(raw: str, data: str, site: str) -> None:
    src = pathlib.Path(site)
    props = emoji_properties(data)
    drawn = dict(TTFont(raw).getBestCmap())
    drawn = {
        c: g for c, g in drawn.items() if c != 0x20 and not 0xE000 <= c < 0xF900
    }  # no private characters
    stays_text = {
        c
        for c in drawn
        if c == ROOK
        or (
            c in props["Emoji"]
            and c < 0x1F000
            and c not in props["Emoji_Presentation"]
            and c not in props["Emoji_Modifier_Base"]
        )
    }
    save(
        raw,
        {c: g for c, g in drawn.items() if c not in stays_text},
        {c: g for c, g in drawn.items() if c in props["Emoji"] or c == ROOK},
        src / "assets/emoji/twemoji.woff2",
    )
    safari = {c: g for c, g in drawn.items() if c not in SAFARI_TEXT_FONT}
    save(raw, safari, None, src / "assets/emoji/twemoji-safari.woff2")
    save_line_font(src / "assets/emoji/line.woff2")

    guards = "\n".join(
        f'  @font-face {{ font-family: "BawtHub Symbols"; src: local("{name}"); unicode-range: {unicode_range(int(c, 16) for c in chars.split())}; }}'
        for name, chars in SAFARI_SYMBOLS.items()
    )
    (src / "app/emojiFont.css").write_text(
        f"""/* Written by scripts/emoji-font/build.sh; edit finish.py there, not this file.
   Every emoji on the site, in Twitter's set (TASK-4764). --font-ui and --font-mono use it. */
@font-face {{
  font-family: "BawtHub Emoji";
  src: url("../assets/emoji/twemoji.woff2") format("woff2");
  font-display: swap;
  unicode-range: {unicode_range({*drawn, VS16, 0x200D})};
}}
/* Safari only. */
@supports (font: -apple-system-body) {{
  @font-face {{ font-family: "BawtHub Line"; src: url("../assets/emoji/line.woff2") format("woff2"); unicode-range: U+E0FF; }}
  @font-face {{ font-family: "BawtHub Line Mono"; src: local("Menlo-Regular"); unicode-range: U+E0FF; }}
{guards}
  @font-face {{
    font-family: "BawtHub Emoji Safari";
    src: url("../assets/emoji/twemoji-safari.woff2") format("woff2");
    font-display: swap;
    unicode-range: {unicode_range({*safari, VS16, 0x200D})};
  }}
}}
""",
        encoding="utf-8",
    )


if __name__ == "__main__":
    main(*sys.argv[1:4])
