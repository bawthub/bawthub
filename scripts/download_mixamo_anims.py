#!/usr/bin/env python3
"""
Download Mixamo animations as FBX (without skin) for the Mika viewer.

Usage:
  1. Log into mixamo.com in Chrome/Firefox
  2. Open DevTools → Application → Cookies → find 'token' cookie value
     OR DevTools → Network → any mixamo API request → Headers → Authorization: Bearer <token>
  3. Run:
       python3 scripts/download_mixamo_anims.py --token YOUR_TOKEN

Output: frontend/public/models/mika/<slug>.fbx
"""

import argparse
import json
import os
import time
import urllib.parse
import urllib.request

OUTPUT_DIR = os.path.join(os.path.dirname(__file__), "../frontend/public/models/mika")
CHARACTER_ID = "ef7aa9da-1dc4-40c2-8f91-0a412b026ce0"  # Mika default (X Bot) — replace if you uploaded Mika

# Animations to download: (search query, output filename)
ANIMATIONS = [
    ("breathing idle", "idle_breathing"),
    ("talking", "idle_talking"),
    ("thinking", "idle_thinking"),
    ("wave", "gesture_wave"),
    ("nodding", "gesture_nod"),
    ("shaking head no", "gesture_headshake"),
    ("looking around", "idle_looking"),
    ("standing idle", "idle_standing"),
]


def mixamo_headers(token: str) -> dict:
    return {
        "Authorization": f"Bearer {token}",
        "X-Api-Key": "mixamo2",
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Origin": "https://www.mixamo.com",
        "Referer": "https://www.mixamo.com/",
    }


def search_animation(query: str, token: str) -> dict[str, object] | None:
    url = f"https://www.mixamo.com/api/v1/products?type=Motion%2C+Pose&limit=10&page=1&query={urllib.parse.quote(query)}"
    req = urllib.request.Request(url, headers=mixamo_headers(token))
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            data = json.loads(r.read())
        results = data.get("results") or []
        if results:
            print(f"  Found '{results[0]['name']}' for query '{query}'")
            return results[0]
        print(f"  No results for '{query}'")
        return None
    except Exception as e:
        print(f"  Search failed for '{query}': {e}")
        return None


def request_download(product_id: str, character_id: str, token: str) -> str | None:
    """Kick off an export job, return the job ID."""
    url = "https://www.mixamo.com/api/v1/animations/export"
    payload = json.dumps(
        {
            "character_id": character_id,
            "product_name": product_id,
            "type": "fbx7_2019",
            "preferences": {
                "format": "fbx7_2019",
                "skin": "false",  # without skin — animation only
                "fps": "30",
                "reducekeyframes": "0",
            },
        }
    ).encode()
    req = urllib.request.Request(
        url, data=payload, headers=mixamo_headers(token), method="POST"
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            data = json.loads(r.read())
        return data.get("job_id") or data.get("id")
    except Exception as e:
        print(f"  Export request failed: {e}")
        return None


def poll_download(job_id: str, token: str, timeout: int = 60) -> str | None:
    """Poll until the export is ready, return download URL."""
    url = f"https://www.mixamo.com/api/v1/animations/export?job_id={job_id}"
    deadline = time.time() + timeout
    while time.time() < deadline:
        req = urllib.request.Request(url, headers=mixamo_headers(token))
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                data = json.loads(r.read())
            status = data.get("status")
            if status == "completed":
                return data.get("job_result") or data.get("download_url")
            if status == "failed":
                print("  Export job failed")
                return None
        except Exception as e:
            print(f"  Poll error: {e}")
        time.sleep(2)
    print("  Timed out waiting for export")
    return None


def download_file(url: str, dest: str) -> bool:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    try:
        tmp = f"{dest}.part"
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, dest)  # a failed download never leaves a skippable dest
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)
        size_kb = os.path.getsize(dest) // 1024
        print(f"  Saved {dest} ({size_kb} KB)")
        return True
    except Exception as e:
        print(f"  Download failed: {e}")
        return False


def main():
    parser = argparse.ArgumentParser(description="Download Mixamo animations for Mika")
    parser.add_argument(
        "--token", required=True, help="Mixamo Bearer token from browser DevTools"
    )
    parser.add_argument(
        "--character",
        default=CHARACTER_ID,
        help="Mixamo character ID (from URL when character is selected)",
    )
    parser.add_argument(
        "--list",
        nargs="+",
        metavar="NAME",
        help="Only download these animation names (partial match)",
    )
    args = parser.parse_args()

    os.makedirs(OUTPUT_DIR, exist_ok=True)
    to_download = ANIMATIONS
    if args.list:
        to_download = [
            (q, n)
            for q, n in ANIMATIONS
            if any(k.lower() in q.lower() or k.lower() in n.lower() for k in args.list)
        ]

    print(f"Downloading {len(to_download)} animations to {OUTPUT_DIR}/\n")

    for query, filename in to_download:
        dest = os.path.join(OUTPUT_DIR, f"{filename}.fbx")
        if os.path.exists(dest):
            print(f"[skip] {filename}.fbx already exists")
            continue

        print(f"[{filename}] Searching: '{query}'")
        product = search_animation(query, args.token)
        if not product:
            continue

        product_id = product.get("id") or product.get("product_id")
        if not isinstance(product_id, str) or not product_id:
            print("  Skipping product without a valid ID")
            continue
        print("  Requesting export (job)…")
        job_id = request_download(product_id, args.character, args.token)
        if not job_id:
            # Some responses return direct URL
            direct = product.get("download_url")
            if isinstance(direct, str) and direct:
                download_file(direct, dest)
            continue

        print(f"  Waiting for export job {job_id}…")
        dl_url = poll_download(job_id, args.token)
        if dl_url:
            download_file(dl_url, dest)
        time.sleep(1)  # be polite

    print("\nDone. Drop any missing files manually from mixamo.com into:")
    print(f"  {OUTPUT_DIR}/")


if __name__ == "__main__":
    main()
