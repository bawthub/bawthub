"""Write tts_voices_manifest.json: kyutai/tts-voices pinned at one revision.

Usage: python make_voices_manifest.py <full revision sha>

Lists every voice embedding (.safetensors) and reference recording (.wav)
with its LFS SHA-256 and size. The Moshi worker fetches the embeddings it
loads from this list (pinned_models.py); the voice backend answers embedding
checks and verifies stand-in recordings against it. Rerun to move the pin.
"""

import json
import re
import sys
import urllib.request
from pathlib import Path

REPO = "kyutai/tts-voices"
OUT = Path(__file__).with_name("tts_voices_manifest.json")


def _pages(revision: str):
    url: str | None = (
        f"https://huggingface.co/api/models/{REPO}/tree/{revision}?recursive=true"
    )
    while url:
        with urllib.request.urlopen(url, timeout=60) as response:
            yield json.load(response)
            link = response.headers.get("Link") or ""
        match = re.search(r'<([^>]+)>;\s*rel="next"', link)
        url = match.group(1) if match else None


def main(revision: str) -> None:
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        sys.exit("revision must be a full 40-character commit SHA")
    files = {}
    for page in _pages(revision):
        for entry in page:
            path = entry["path"]
            if entry["type"] != "file" or not path.endswith((".safetensors", ".wav")):
                continue
            lfs = entry.get("lfs")
            if not lfs:
                sys.exit(f"{path} is not an LFS file; no SHA-256 to pin")
            files[path] = [lfs["oid"], lfs["size"]]
    manifest = {
        "repo": REPO,
        "revision": revision,
        "files": dict(sorted(files.items())),
    }
    OUT.write_text(json.dumps(manifest, separators=(",", ":")) + "\n")
    print(f"{OUT.name}: {len(files)} files at {revision}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
