"""TASK-2265: the Kokoro adapter closes the socket after the final audio."""

import msgpack
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

pytest.importorskip("pysbd")
from bawthub.tts import kokoro_adapter_server as kokoro  # noqa: E402


class _Engine:
    def synthesize(self, text: str, voice: str) -> np.ndarray:
        return np.zeros(4800, dtype=np.float32)


def test_socket_closes_after_eos(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(kokoro, "_engine", _Engine())
    app = FastAPI()
    app.add_api_websocket_route("/ws", kokoro.tts_streaming)
    with TestClient(app).websocket_connect("/ws") as ws:
        assert msgpack.unpackb(ws.receive_bytes())["type"] == "Ready"
        ws.send_bytes(msgpack.packb({"type": "Text", "text": "Hello there."}))
        ws.send_bytes(msgpack.packb({"type": "Eos"}))
        types = []
        with pytest.raises(WebSocketDisconnect):
            while True:
                types.append(msgpack.unpackb(ws.receive_bytes())["type"])
        assert "Audio" in types
