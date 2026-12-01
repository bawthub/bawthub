import logging

import pytest

from bawthub import log_format
from bawthub.log_format import QuietAccessFilter, VoiceFormatter, log_probe_state


def _record(
    msg: str, level: int = logging.INFO, name: str = "uvicorn.access"
) -> logging.LogRecord:
    r = logging.LogRecord(name, level, __file__, 1, msg, None, None)
    r.created = 1794628883.582
    r.msecs = 582.0
    return r


def test_format_is_utc_ms_one_line():
    line = VoiceFormatter().format(_record("hello", logging.WARNING, "bawthub.x"))
    assert line == "2026-11-14T04:01:23.582Z WARN voice bawthub.x hello"


def test_multiline_message_stays_one_line():
    line = VoiceFormatter().format(_record("hello\nworld\r!", name="bawthub.x"))
    assert "\n" not in line and "\r" not in line
    assert line.endswith("bawthub.x hello\\nworld\\r!")


def test_quiet_filter_drops_successful_polls_only():
    f = QuietAccessFilter()
    assert not f.filter(_record('10.0.0.1:5 - "GET /v1/health HTTP/1.1" 200 OK'))
    assert not f.filter(
        _record(
            '10.0.0.1:5 - "GET /v1/tts/voices?only_available=false HTTP/1.1" 200 OK'
        )
    )
    assert f.filter(
        _record('10.0.0.1:5 - "GET /v1/health HTTP/1.1" 503 Service Unavailable')
    )
    assert f.filter(_record('10.0.0.1:5 - "POST /v1/tts/restart HTTP/1.1" 200 OK'))


def test_probe_logs_only_on_state_change(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(log_format, "_probe_state", {})
    log = logging.getLogger("bawthub.probe-test")
    with caplog.at_level(logging.INFO, logger="bawthub.probe-test"):
        for ok in (False, False, True, True, False):
            log_probe_state(log, "http://tts:1/x", ok, "d")
    assert [r.getMessage().split()[0] for r in caplog.records] == [
        "probe_down",
        "probe_up",
        "probe_down",
    ]
