import asyncio
import hashlib
import io
import json
import subprocess

import launch_agent
import model
import msgpack
import pytest
from aiohttp import WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer
from server import create_app
from streaming import DELAY_SAMPLES, FRAME_SIZE, Stream


def audio(size=FRAME_SIZE):
    return {"type": "Audio", "pcm": [0.0] * size}


def test_word_punctuation_and_pause_score():
    pieces = iter(["▁Hel", "lo", "!", "▁world", ""])
    scores = [0.01, 0.02, 0.9]
    stream = Stream(lambda pcm: (next(pieces), scores))
    assert stream.process(audio(128)) == []
    first = stream.process(audio(FRAME_SIZE - 128))
    assert first == [{"type": "Step", "step_idx": 0, "prs": scores}]
    events = stream.process(audio(FRAME_SIZE * 4))
    assert [event["text"] for event in events if event["type"] == "Word"] == [
        "Hello!",
        "world",
    ]
    assert events[-1]["prs"] == scores


def test_pad_emits_final_word_before_step_even_with_low_pause_score():
    pieces = iter(["▁Light", "s", ".", ""])
    scores = [0.02, 0.02, 0.1]
    stream = Stream(lambda pcm: (next(pieces), scores))
    assert all(
        event["type"] == "Step" for event in stream.process(audio(FRAME_SIZE * 3))
    )
    events = stream.process(audio())
    assert events == [
        {"type": "Word", "text": "Lights.", "start_time": 0.0},
        {"type": "Step", "step_idx": 3, "prs": scores},
    ]


def test_marker_waits_for_samples_after_partial_input_and_flushes_final_word():
    pieces = iter([*([""] * 6), "▁Last"])
    stream = Stream(lambda pcm: (next(pieces), [0.02, 0.02, 0.2]))
    stream.process(audio(128))
    stream.process({"type": "Marker", "id": 7})
    stream.process({"type": "Marker", "id": 9})
    assert all(
        event["type"] == "Step" for event in stream.process(audio(DELAY_SAMPLES))
    )
    events = stream.process(audio())
    assert [event["type"] for event in events] == ["Word", "Marker", "Marker", "Step"]
    assert events[0]["text"] == "Last"
    assert [event["id"] for event in events[1:3]] == [7, 9]


@pytest.mark.parametrize("bad", [{"type": "Audio", "pcm": [float("nan")]}, {}, False])
def test_bad_input_is_rejected(bad):
    with pytest.raises(ValueError):
        Stream(lambda pcm: ("", [0.1, 0.1, 0.1])).process(bad)


def test_model_pin_rejects_same_size_tampering_and_bad_download(tmp_path, monkeypatch):
    data = b"matching"
    monkeypatch.setattr(
        model, "FILES", {"fixture": (len(data), hashlib.sha256(data).hexdigest())}
    )
    urls = []

    def fetch(url, *, timeout):
        urls.append(url)
        return io.BytesIO(data)

    monkeypatch.setattr(model, "urlopen", fetch)
    path = model.prepare(tmp_path, fetch=True) / "fixture"
    assert urls == [
        f"https://huggingface.co/{model.REPO}/resolve/{model.REVISION}/fixture"
    ]
    assert model.prepare(tmp_path) == path.parent
    path.write_bytes(b"replaced")
    with pytest.raises(ValueError, match="Unverified"):
        model.prepare(tmp_path)
    monkeypatch.setattr(model, "urlopen", lambda *_, **__: io.BytesIO(b"wrong"))
    with pytest.raises(ValueError, match="SHA-256"):
        model.prepare(tmp_path, fetch=True)
    assert list(path.parent.iterdir()) == [path]
    assert path.read_bytes() == b"replaced"


def test_ws_handshake_health_busy_and_browser_rejection(tmp_path):
    async def run():
        app = create_app(
            tmp_path, lambda _: lambda: Stream(lambda pcm: ("", [0, 0, 1]))
        )
        async with TestClient(TestServer(app)) as client:
            health = await client.get("/health")
            assert health.status == 200
            assert (await health.json())["device"] == "mlx"
            route = "/api/asr-streaming"
            with pytest.raises(WSServerHandshakeError) as error:
                await client.ws_connect(route, origin="https://example.test")
            assert error.value.status == 403
            async with client.ws_connect(route) as ws:
                assert msgpack.unpackb((await ws.receive()).data) == {"type": "Ready"}
                async with client.ws_connect(route) as busy:
                    assert (
                        msgpack.unpackb((await busy.receive()).data)["type"] == "Error"
                    )
                await ws.send_bytes(msgpack.packb(audio(), use_single_float=True))
                assert msgpack.unpackb((await ws.receive()).data)["prs"] == [0, 0, 1]

    asyncio.run(run())


def test_launch_agent_restores_previous_worker_when_new_job_fails(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("HOME", str(tmp_path))
    agent = launch_agent.LaunchAgent("fixture")
    agent.root.mkdir(parents=True)
    agent.plist.parent.mkdir(parents=True)
    agent.plist.write_bytes(b"previous plist")
    previous = {"generation": "old", "port": 8088, "version": "old"}
    agent.receipt.write_text(json.dumps(previous))
    monkeypatch.setattr(launch_agent, "prepare", lambda *_, **__: None)
    monkeypatch.setattr(launch_agent, "install_uv", lambda build: build / "uv")
    monkeypatch.setattr(subprocess, "run", lambda *_, **__: None)
    events = []
    monkeypatch.setattr(agent, "bootout", lambda: events.append("bootout"))

    def ctl(*args):
        events.append(args[0])
        if args[0] == "bootstrap" and events.count("bootstrap") == 1:
            raise subprocess.CalledProcessError(1, args)

    monkeypatch.setattr(agent, "ctl", ctl)
    with pytest.raises(subprocess.CalledProcessError):
        agent.install()
    assert events == ["print", "bootout", "bootstrap", "bootout", "bootstrap"]
    assert agent.plist.read_bytes() == b"previous plist"
    assert agent.current() == previous
    assert not list(agent.root.glob("worker-*"))
