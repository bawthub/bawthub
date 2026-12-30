"""Record the sample a bot's page plays for each live call voice (TASK-4655).

OpenAI has no sample to download and charges for every session, so each voice is
recorded once and shipped in ``frontend/public/voice-samples/openai-live``. Needs
the OpenAI API connection, so run it where the voice backend runs::

    python scripts/record_live_voices.py MODEL OUT_DIR VOICE [VOICE ...]
"""

import asyncio
import json
import re
import sys
from pathlib import Path

import numpy as np
import soundfile

from bawthub.constants import SAMPLE_RATE
from bawthub.live_voice.openai_live import OpenAILive
from bawthub.live_voice.provider import SpokenAudio, SpokenText, Usage

LINE = "Hi! This is how I sound when you call me. What can I help you with today?"
TRIES = 3
LONGEST_SEC = 14.0
STEP_SEC = 0.08
QUIET = 0.004
PAD = int(0.12 * SAMPLE_RATE)


def words(text: str) -> list[str]:
    return re.findall(r"[a-z']+", text.lower())


async def record(model: str, voice: str) -> tuple[np.ndarray, str, float]:
    """What it said, the words of it, and the seconds charged."""
    live = OpenAILive(
        model=model,
        voice=voice,
        instructions="You read one line aloud, in English, then stay silent.",
        history=[
            {
                "role": "developer",
                "content": "Immediately say the following exactly and in full, in a warm, "
                f"natural voice, then stop and say nothing more: {LINE}",
            }
        ],
    )
    await live.open()
    heard: list[np.ndarray] = []
    said: list[str] = []
    seconds = 0.0

    async def listen() -> None:
        nonlocal seconds
        async for event in live.events():
            if isinstance(event, SpokenAudio):
                heard.append(event.pcm)
            elif isinstance(event, SpokenText):
                said.append(event.text)
            elif isinstance(event, Usage):
                seconds = max(seconds, event.seconds)

    listening = asyncio.create_task(listen())
    clock = asyncio.get_running_loop().time
    started = clock()
    silence = np.zeros(int(STEP_SEC * SAMPLE_RATE), np.float32)
    done_at = None
    while clock() - started < LONGEST_SEC and not listening.done():
        await live.send_audio(silence)
        await asyncio.sleep(STEP_SEC)
        if done_at is None and len(words("".join(said))) >= len(words(LINE)):
            done_at = clock()
        # Its words can come before their sound.
        tail = np.concatenate(heard[-8:]) if heard else silence
        if done_at and clock() - done_at > 1.5 and np.abs(tail).max() < QUIET:
            break
    await live.close()
    await asyncio.wait([listening], timeout=5)
    pcm = np.concatenate(heard) if heard else silence
    loud = np.flatnonzero(np.abs(pcm) > QUIET)
    if loud.size:
        pcm = pcm[max(0, loud[0] - PAD) : loud[-1] + PAD]
    return pcm, "".join(said).strip(), seconds


async def main(model: str, out: Path, voices: list[str]) -> int:
    out.mkdir(parents=True, exist_ok=True)
    failed = 0
    for voice in voices:
        for _ in range(TRIES):
            pcm, said, seconds = await record(model, voice)
            right = words(said) == words(LINE)
            facts = {
                "voice": voice,
                "ok": right,
                "said": said,
                "sample_sec": round(len(pcm) / SAMPLE_RATE, 2),
                "peak": round(float(np.abs(pcm).max()), 3),
                "charged_sec": seconds,
            }
            print(json.dumps(facts, ensure_ascii=False), flush=True)
            if right:
                soundfile.write(out / f"{voice}.mp3", pcm, SAMPLE_RATE, format="MP3")
                break
        else:
            failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1], Path(sys.argv[2]), sys.argv[3:])))
