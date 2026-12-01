# bawthub_tts (HA custom component mirror)

This directory mirrors the live Home Assistant custom component deployed at:
- `/mnt/user/appdata/hass/custom_components/bawthub_tts`

The live install still runs the older copy as `custom_components/unmute_tts`
(`platform: unmute_tts` in `configuration.yaml`), pointed straight at Moshi
on `:8089`.

Purpose:
- Keep the deployed TTS bridge source tracked in this repo.
- Make agent-driven review, diff, and rollback workflows reproducible.

Primary file:
- `tts.py`: websocket TTS bridge from HA TTS API -> the voice backend `ws://<host>/api/v1/tts/stream`
  (preferred: it wakes a sleeping Moshi TTS or uses the voice's Pocket stand-in), or
  Moshi's own `/api/tts_streaming` (legacy direct URL, bypasses idle sleep).

Behavior notes:
- Uses HA streaming TTS path (`async_stream_tts_audio`).
- Emits OGG chunks as they arrive from websocket.
- Uses voice aliases and optional dynamic `/api/v1/tts/voices` catalog fetch.

Known gaps:
- YAML-only config (no config flow).
- Limited language set (`en`, `en-US`).
- Word-by-word text forwarding can affect prosody.
