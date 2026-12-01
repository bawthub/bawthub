# bawthub_stt (HA custom component mirror)

This directory mirrors the live Home Assistant custom component deployed at:
- `/mnt/user/appdata/hass/custom_components/bawthub_stt`

Purpose:
- Keep the deployed STT bridge source tracked in this repo.
- Make agent-driven review, diff, and rollback workflows reproducible.

Primary file:
- `stt.py`: websocket STT bridge from HA STT API -> bawthub `/api/asr-streaming`.

Current latency-sensitive settings:
- `STT_FLUSH_SEC = 0.12`
- `POST_SEND_IDLE_TIMEOUT_S = 0.25`

Known gaps:
- YAML-only config (no config flow).
- Hardcoded header token (`public_token`).
- No explicit marker ACK wait; completion uses idle timeout heuristic.
