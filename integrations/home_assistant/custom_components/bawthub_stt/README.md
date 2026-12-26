# bawthub_stt (HA custom component mirror)

This directory mirrors the live Home Assistant custom component deployed at:
- `/mnt/user/appdata/hass/custom_components/bawthub_stt`

Purpose:
- Keep the deployed STT bridge source tracked in this repo.
- Make agent-driven review, diff, and rollback workflows reproducible.

Primary file:
- `stt.py`: websocket STT bridge from HA STT API -> bawthub `/api/asr-streaming`.

End of a request: after the audio it sends `TAIL_SILENCE_FRAMES` of silence so
the recognizer can finish the last words, then a marker, then more silence until
the server answers the marker. It gives up after `POST_SEND_MAX_WAIT_S`.

Known gaps:
- YAML-only config (no config flow).
- Hardcoded header token (`public_token`).
