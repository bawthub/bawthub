"""Standard log format for the voice backend (TASK-2225).

One line per event: ``2026-11-14T04:21:23.582Z INFO voice <logger> <message>``,
UTC with milliseconds, matching llm-bawt's standard formatter. Successful
uvicorn access lines for polled paths are dropped (failures still log), and
upstream probes log only when their up/down state changes.
"""

from __future__ import annotations

import logging
import re
import time

_LEVELS = {"WARNING": "WARN", "CRITICAL": "ERROR"}

# Paths that health checkers and the UI poll constantly.
QUIET_ACCESS_RE = re.compile(
    r'"(?:GET|HEAD) /v1/(?:health|tts/voices|tts/providers|voice-sessions)(?:[/?][^ "]*)? HTTP/[\d.]+" (?:[23]\d\d)\b'
)


class VoiceFormatter(logging.Formatter):
    converter = time.gmtime

    def format(self, record: logging.LogRecord) -> str:
        ts = time.strftime("%Y-%m-%dT%H:%M:%S", self.converter(record.created))
        level = _LEVELS.get(record.levelname, record.levelname)
        msg = record.getMessage().replace("\r", "\\r").replace("\n", "\\n")
        if record.exc_info:
            msg = f"{msg} exc={self.formatException(record.exc_info)!r}"
        return f"{ts}.{int(record.msecs):03d}Z {level} voice {record.name} {msg}"


class QuietAccessFilter(logging.Filter):
    """Drop successful access lines for polled paths."""

    def filter(self, record: logging.LogRecord) -> bool:
        return not QUIET_ACCESS_RE.search(record.getMessage())


_configured = False


def configure_voice_logging(level: int = logging.INFO) -> None:
    """Install the standard formatter on root and uvicorn handlers. Idempotent."""
    global _configured
    root = logging.getLogger()
    if not root.handlers:
        root.addHandler(logging.StreamHandler())
    root.setLevel(level)
    fmt = VoiceFormatter()
    for name in ("", "uvicorn", "uvicorn.error", "uvicorn.access"):
        for handler in logging.getLogger(name).handlers:
            handler.setFormatter(fmt)
    if not _configured:
        logging.getLogger("uvicorn.access").addFilter(QuietAccessFilter())
        # httpx logs every request at INFO; keep only warnings and errors.
        logging.getLogger("httpx").setLevel(logging.WARNING)
        _configured = True


_probe_state: dict[str, bool] = {}


def log_probe_state(logger: logging.Logger, url: str, ok: bool, detail: str) -> None:
    """Log an upstream probe only when its up/down state changes."""
    previous = _probe_state.get(url)
    _probe_state[url] = ok
    if previous == ok:
        return
    if ok:
        logger.info("probe_up url=%s %s", url, detail)
    else:
        logger.warning("probe_down url=%s %s", url, detail)
