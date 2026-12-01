"""Small stream-handler helpers formerly imported from fastrtc.

BawtHub runs its own websocket transport and used only these helpers from
fastrtc. Keeping them here drops fastrtc and its gradio<6 pin, which held
gradio, starlette and pillow on vulnerable releases.
"""

from __future__ import annotations

import asyncio
from abc import ABC, abstractmethod
from typing import Any

import numpy as np
from numpy.typing import NDArray


class AdditionalOutputs:
    """Non-audio output emitted by a handler alongside the audio stream."""

    def __init__(self, *args: Any) -> None:
        self.args = args


class CloseStream:
    """Emitted by a handler to ask the transport to close the stream."""

    def __init__(self, msg: str = "Stream closed") -> None:
        self.msg = msg


def audio_to_float32(audio: NDArray[np.int16 | np.float32]) -> NDArray[np.float32]:
    """Convert int16 PCM to float32 in [-1.0, 1.0); float32 passes through."""
    if audio.dtype == np.int16:
        return audio.astype(np.float32) / 32768.0
    if audio.dtype == np.float32:
        return audio  # type: ignore[return-value]
    raise TypeError(f"Unsupported audio data type: {audio.dtype}")


async def wait_for_item(queue: asyncio.Queue, timeout: float = 0.1) -> Any:
    """Return the next queue item, or None if none arrives within ``timeout``."""
    try:
        return await asyncio.wait_for(queue.get(), timeout=timeout)
    except (TimeoutError, asyncio.TimeoutError):
        return None


class AsyncStreamHandler(ABC):
    """Base for async audio handlers: subclasses implement receive, emit and copy."""

    def __init__(
        self,
        input_sample_rate: int = 48000,
        output_sample_rate: int = 24000,
        output_frame_size: int | None = None,
    ) -> None:
        if output_sample_rate % 50 != 0:
            raise ValueError(
                f"output_sample_rate must be a multiple of 50, got {output_sample_rate}"
            )
        self.input_sample_rate = input_sample_rate
        self.output_sample_rate = output_sample_rate
        # 20 ms frames, as fastrtc derived it; the passed value is advisory.
        self.output_frame_size = output_sample_rate // 50

    @abstractmethod
    async def receive(self, frame: tuple[int, NDArray[np.int16]]) -> None: ...

    @abstractmethod
    async def emit(self) -> Any: ...

    @abstractmethod
    def copy(self) -> AsyncStreamHandler: ...

    async def start_up(self) -> None:  # noqa: B027 - optional hook, no-op by default
        """Optional async startup hook."""
