"""Write tts_voices_tags.json: gender and same-speaker groups for every voice.

Usage: python scan_voice_tags.py [--cache DIR]

Reads the pinned voice list (tts_voices_manifest.json), fetches each reference
recording (.wav) at the pinned revision, and tags it offline:

* speaker: an ECAPA-TDNN speaker embedding (speechbrain, pinned revision).
  Voices whose embeddings are close (average-linkage clustering, cosine
  similarity >= SAME_SPEAKER_SIMILARITY) share a speaker group, labelled by
  the group's first path.
* gender: from the recording's median voiced pitch (pYIN). Below
  MALE_MAX_HZ is "male", above FEMALE_MIN_HZ "female", between "unsure".
  Every voice in a speaker group takes the group's majority tag.

Deterministic: CPU inference, fixed model revision, fixed audio window, so
the same manifest gives the same file. Rerun after moving the manifest pin;
voices whose hash is unchanged reuse their cached embedding.

Dependencies (scan time only, not the image): torch, torchaudio,
speechbrain, librosa, scipy, numpy.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import urllib.request
from collections import Counter
from pathlib import Path

HERE = Path(__file__).parent
MANIFEST = HERE / "tts_voices_manifest.json"
OUT = HERE / "tts_voices_tags.json"

MODEL = "speechbrain/spkrec-ecapa-voxceleb"
MODEL_REVISION = "0f99f2d0ebe89ac095bcc5903c4dd8f72b367286"
SAMPLE_RATE = 16000
WINDOW_SECONDS = 12.0
SAME_SPEAKER_SIMILARITY = 0.59
MALE_MAX_HZ = 150.0
FEMALE_MIN_HZ = 175.0


def _fetch(repo: str, revision: str, path: str, sha256: str, cache: Path) -> Path:
    target = cache / sha256
    if target.exists():
        return target
    url = f"https://huggingface.co/{repo}/resolve/{revision}/{path}"
    with urllib.request.urlopen(url, timeout=120) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != sha256:
        raise ValueError(f"{path}: hash mismatch")
    target.write_bytes(data)
    return target


def _audio(path: Path):
    import librosa

    wave, _ = librosa.load(path, sr=SAMPLE_RATE, mono=True, duration=WINDOW_SECONDS)
    return wave


def _pitch(wave) -> float | None:
    import librosa
    import numpy as np

    f0, voiced, _ = librosa.pyin(wave, fmin=60, fmax=400, sr=SAMPLE_RATE)
    f0 = f0[voiced & ~np.isnan(f0)]
    return round(float(np.median(f0)), 1) if f0.size else None


def _gender(f0: float | None) -> str:
    if f0 is None:
        return "unsure"
    if f0 <= MALE_MAX_HZ:
        return "male"
    if f0 >= FEMALE_MIN_HZ:
        return "female"
    return "unsure"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, default=HERE / ".voice-cache")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)

    import numpy as np
    import torch
    from scipy.cluster.hierarchy import fcluster, linkage
    from speechbrain.inference.speaker import EncoderClassifier

    torch.use_deterministic_algorithms(True)
    torch.set_num_threads(4)
    manifest = json.loads(MANIFEST.read_text())
    wavs = sorted(p for p in manifest["files"] if p.endswith(".wav"))
    from huggingface_hub import snapshot_download

    model_dir = snapshot_download(
        MODEL, revision=MODEL_REVISION, cache_dir=str(args.cache / "hf")
    )
    encoder = EncoderClassifier.from_hparams(
        source=model_dir,
        run_opts={"device": "cpu"},
        savedir=str(args.cache / "model"),
    )

    embeddings, pitches = [], {}
    for i, path in enumerate(wavs, 1):
        sha, _size = manifest["files"][path]
        emb_file = args.cache / f"{sha}.ecapa.npy"
        local = _fetch(manifest["repo"], manifest["revision"], path, sha, args.cache)
        wave = _audio(local)
        if emb_file.exists():
            emb = np.load(emb_file)
        else:
            with torch.no_grad():
                emb = (
                    encoder.encode_batch(torch.from_numpy(wave).unsqueeze(0))
                    .squeeze()
                    .numpy()
                )
            np.save(emb_file, emb)
        embeddings.append(emb / np.linalg.norm(emb))
        pitches[path] = _pitch(wave)
        if i % 50 == 0:
            print(f"{i}/{len(wavs)}", flush=True)

    matrix = np.stack(embeddings)
    labels = fcluster(
        linkage(matrix, method="average", metric="cosine"),
        t=1.0 - SAME_SPEAKER_SIMILARITY,
        criterion="distance",
    )
    groups: dict[int, list[str]] = {}
    for path, label in zip(wavs, labels, strict=False):
        groups.setdefault(int(label), []).append(path)

    voices = {}
    for members in groups.values():
        votes = Counter(_gender(pitches[p]) for p in members)
        decided = [(n, g) for g, n in votes.items() if g != "unsure"]
        group_gender = max(decided)[1] if decided else "unsure"
        group_id = members[0]
        for path in members:
            voices[path] = {
                "gender": group_gender,
                "pitch_hz": pitches[path],
                "speaker": group_id,
                "speaker_size": len(members),
            }

    OUT.write_text(
        json.dumps(
            {
                "repo": manifest["repo"],
                "revision": manifest["revision"],
                "model": MODEL,
                "model_revision": MODEL_REVISION,
                "same_speaker_similarity": SAME_SPEAKER_SIMILARITY,
                "voices": dict(sorted(voices.items())),
            },
            indent=1,
        )
        + "\n"
    )
    print(f"wrote {OUT}: {len(voices)} voices, {len(groups)} speakers")


if __name__ == "__main__":
    main()
