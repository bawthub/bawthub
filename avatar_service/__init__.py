"""Optional live photoreal avatar service (AVTR-1 wrapper).

This package is BawtHub glue around the upstream AVTR-1 renderer and streamer
(https://github.com/avaturn-live/avtr-1). The upstream code and weights are
PolyForm Noncommercial; they are fetched when an operator builds the optional
``avatar`` image and are never shipped in BawtHub's published images.

Two processes run in the container:

- ``avatar_service.renderer_app`` (renderer env): the upstream GPU renderer plus
  a runtime portrait-upload route and a configurable output size.
- ``avatar_service.stream_app`` (streamer env): WebRTC signaling for one browser
  session at a time. The browser sends the bot's decoded TTS audio over a data
  channel; the service returns lip-synced video with the same audio, in sync.
"""

import os


def output_size() -> tuple[int, int]:
    """(height, width) of the rendered frame, from AVATAR_OUTPUT_SIZE=HxW."""
    raw = os.environ.get("AVATAR_OUTPUT_SIZE", "720x720")
    h, w = (int(v) for v in raw.lower().split("x", 1))
    if h % 16 or w % 16:
        raise ValueError(f"AVATAR_OUTPUT_SIZE must be multiples of 16, got {raw}")
    return h, w
