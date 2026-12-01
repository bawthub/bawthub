"""The installer's Pocket probe proves the service token (TASK-1303).

Under the picker policy (``selected-subject``) an unnamed caller gets 401
past the public probes, so the readiness probe names itself as a job and
sends the exported service token. The tenant compose switches to that policy
only once the pinned frontend image admits verified service callers.
"""

from pathlib import Path

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"


def test_pocket_readiness_probe_proves_the_service_token():
    script = (DEPLOY / "bootstrap.sh").read_text()
    probe = script[script.index("voice_probe() {") : script.index("agent_probe() {")]
    assert "BAWTHUB_SERVICE_TOKEN_FILE" in probe
    assert '"X-Agent-Cron": "bootstrap-verify"' in probe
    for call in (
        '"/providers", {headers,',
        '"/voices?provider=pocket", {headers,',
        "headers:{...headers,",
    ):
        assert call in probe, call
