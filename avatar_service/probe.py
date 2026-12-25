"""End-to-end probe: connect like a browser, send speech, record what comes back.

    python -m avatar_service.probe --url http://127.0.0.1:8095 --avatar maria \
        --speech speech.wav --out /tmp/avatar-probe.mp4

Prints time to first video frame, the delay from the first speech chunk sent
to the first frame whose audio is non-silent (mouth-to-ear latency), and the
received resolution. Uses the streamer env (aiortc, av, httpx),
and the service's AVATAR_SERVICE_TOKEN from the environment.
"""

import argparse
import asyncio
import json
import os
import time

import av
import httpx
import numpy as np
from aiortc import RTCPeerConnection, RTCSessionDescription
from aiortc.contrib.media import MediaRecorder


def load_pcm24k(path: str) -> bytes:
    container = av.open(path)
    resampler = av.AudioResampler(format="s16", layout="mono", rate=24000)
    out = bytearray()
    for frame in container.decode(audio=0):
        for f in resampler.resample(frame):
            out += f.to_ndarray().astype("<i2").tobytes()
    return bytes(out)


async def main(args: argparse.Namespace) -> None:
    pc = RTCPeerConnection()
    pc.addTransceiver("video", direction="recvonly")
    pc.addTransceiver("audio", direction="recvonly")
    channel = pc.createDataChannel("speech", ordered=True)
    recorder = MediaRecorder(args.out)
    stats: dict[str, float] = {}
    t0 = time.monotonic()
    sent_at: list[float] = []

    async def watch_audio(track) -> None:
        while True:
            frame = await track.recv()
            arr = frame.to_ndarray()
            if sent_at and "first_voiced" not in stats and np.abs(arr).max() > 800:
                stats["first_voiced"] = time.monotonic() - sent_at[0]

    @pc.on("track")
    def on_track(track) -> None:
        if track.kind == "video":

            async def first_frame() -> None:
                frame = await track.recv()
                stats["first_frame"] = time.monotonic() - t0
                stats["width"], stats["height"] = frame.width, frame.height
                recorder.addTrack(track)
                await recorder.start()

            asyncio.ensure_future(first_frame())
        else:
            asyncio.ensure_future(watch_audio(track))

    await pc.setLocalDescription(await pc.createOffer())
    async with httpx.AsyncClient(timeout=240) as http:
        r = await http.post(
            f"{args.url}/offer",
            headers={"Authorization": f"Bearer {os.environ['AVATAR_SERVICE_TOKEN']}"},
            json={
                "sdp": pc.localDescription.sdp,
                "type": "offer",
                "avatar_id": args.avatar,
            },
        )
        r.raise_for_status()
        ans = r.json()
    stats["offer_s"] = time.monotonic() - t0
    await pc.setRemoteDescription(
        RTCSessionDescription(sdp=ans["sdp"], type=ans["type"])
    )

    while channel.readyState != "open":
        await asyncio.sleep(0.05)
    await asyncio.sleep(args.lead)
    pcm = load_pcm24k(args.speech)
    step = 24000 * 2 // 50  # 20 ms
    sent_at.append(time.monotonic())
    for i in range(0, len(pcm), step):
        channel.send(pcm[i : i + step])
        await asyncio.sleep(0.02 / args.speedup)
    channel.send(json.dumps({"t": "end"}))
    await asyncio.sleep(len(pcm) / 48000 + args.tail)
    await recorder.stop()
    await pc.close()
    print(json.dumps({k: round(v, 3) for k, v in stats.items()}))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--url", default="http://127.0.0.1:8095")
    p.add_argument("--avatar", required=True)
    p.add_argument("--speech", required=True)
    p.add_argument("--out", default="/tmp/avatar-probe.mp4")
    p.add_argument("--lead", type=float, default=2.0, help="idle seconds before speech")
    p.add_argument("--tail", type=float, default=2.0)
    p.add_argument(
        "--speedup", type=float, default=1.0, help=">1 sends faster than real time"
    )
    asyncio.run(main(p.parse_args()))
