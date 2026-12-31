#!/usr/bin/env bash
# Rebuilds the site's emoji font (TASK-4764): src/assets/emoji/twemoji*.woff2 and
# src/app/emojiFont.css. Takes about 15 minutes and needs python3-venv, curl, tar.
#   scripts/emoji-font/build.sh <empty work dir>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=${1:?usage: build.sh <empty work dir>}
mkdir -p "$work/14" "$work/17" "$work/svg"
work=$(cd "$work" && pwd)
curl -fsSL https://github.com/twitter/twemoji/archive/refs/tags/v14.0.2.tar.gz | tar xz -C "$work/14" --strip-components=1
curl -fsSL https://github.com/jdecked/twemoji/archive/refs/tags/v17.0.3.tar.gz | tar xz -C "$work/17" --strip-components=1
curl -fsSL -o "$work/emoji-data.txt" https://www.unicode.org/Public/17.0.0/ucd/emoji/emoji-data.txt
# 14 last, so it wins: saved avatars are drawn from 14, and 17 only adds what's newer.
python3 - "$work" <<'PY'
import pathlib, shutil, sys
work = pathlib.Path(sys.argv[1])
for version in ("17", "14"):
    for svg in (work / version / "assets/svg").glob("*.svg"):
        name = "_".join(p.zfill(4) for p in svg.stem.split("-") if p != "fe0f")
        shutil.copy(svg, work / "svg" / f"emoji_u{name}.svg")
PY
cp "$here/rook.svg" "$work/svg/emoji_u2656.svg" # our own drawing, the same as llm-bawt's media/avatar.py
python3 -m venv "$work/venv"
"$work/venv/bin/pip" -q install nanoemoji==0.16.0 fonttools==4.69.1 brotli==1.2.1
cd "$work"
PATH="$work/venv/bin:$PATH" nanoemoji --color_format=glyf_colr_0 --family="BawtHub Emoji" --output_file=raw.ttf --build_dir=build svg/*.svg
venv/bin/python "$here/finish.py" build/raw.ttf emoji-data.txt "$here/../../src"
