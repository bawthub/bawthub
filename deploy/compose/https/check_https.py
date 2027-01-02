#!/usr/bin/env python3
"""Check the built-in HTTPS overlay end to end against a disposable test CA.

Run on a Docker host (stdlib only):
    python3 deploy/compose/https/check_https.py [--receipt FILE]

It starts the real docker-compose.https.yml (https-acme + https-edge) beside:

- Pebble, Let's Encrypt's test ACME CA, validating DNS-01 against
- pebble-challtestsrv, a DNS server whose TXT records are set over HTTP by a
  test-only acme.sh hook (dns_challtest) reading its URL from the same 0600
  credentials env file a real DNS provider's API keys use;
- a stub frontend answering as the Compose service name "frontend".

Then it checks, from this host through the published HTTPS port:

- the certificate is issued and installed, and https-edge serves the stub
  with a chain that verifies against Pebble's root for the tenant name;
- an installation with P-256 keys (made before TASK-5097), once restarted with
  the current script, keeps its valid certificate (no reissue) while its
  account moves to a P-384 key;
- a forced renewal then installs a new certificate with a P-384 key and Traefik
  serves it without a restart (the reload command rewrites its watched config);
- no DNS credential value appears in either service's logs;
- after a name change whose issuance fails, https-acme is not healthy and
  https-edge no longer serves the old name's certificate; once the new name
  is issued it is served and the old name is no longer renewed.

Nothing touches a live stack: the project, network and volumes are named
t2545-check-<id> and removed on exit.
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
COMPOSE_DIR = HERE.parent
OVERLAY = COMPOSE_DIR / "docker-compose.https.yml"
DOMAIN = "hub.example.test"
NEW_DOMAIN = "new.example.test"
PEBBLE = "ghcr.io/letsencrypt/pebble@sha256:0c81f05db371f436c97fb894bd6d2ab8fc9c8e2ce40f8bef8a8e15941bcd75ef"
CHALLTEST = "ghcr.io/letsencrypt/pebble-challtestsrv@sha256:0152c8cb506e2ecba2900ed47d23932e27e3e6575a7d2c8ef93c7719ee3dea4c"
STUB_IMAGE = "python:3.12-slim"
MARKER = "t2545-stub-frontend"
SECRET = "sample-credential-" + uuid.uuid4().hex[:12]

HOOK = """#!/usr/bin/env sh
# Test-only acme.sh DNS hook: publish/remove the TXT record on challtestsrv.
dns_challtest_add() {
  curl -fsS -X POST -d "{\\"host\\":\\"$1.\\",\\"value\\":\\"$2\\"}" "$CHALLTEST_URL/set-txt"
}
dns_challtest_rm() {
  curl -fsS -X POST -d "{\\"host\\":\\"$1.\\"}" "$CHALLTEST_URL/clear-txt"
}
"""

STUB = f"""
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = ("{MARKER} " + self.headers.get("Host", "") + " " + self.headers.get("X-Forwarded-Proto", "")).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers()
        self.wfile.write(body)
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(("0.0.0.0", 3000), H).serve_forever()
"""


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Check:
    def __init__(self) -> None:
        self.id = uuid.uuid4().hex[:8]
        self.project = f"t2545-check-{self.id}"
        self.tmp = Path(tempfile.mkdtemp(prefix=self.project + "-"))
        self.port = free_port()
        self.domain = DOMAIN
        self.results: list[dict] = []

    # ── plumbing ─────────────────────────────────────────────────────────
    def write_fixtures(self, acme_args: str = "") -> None:
        hook = self.tmp / "dns_challtest.sh"
        hook.write_text(HOOK)
        hook.chmod(0o644)
        (self.tmp / "stub.py").write_text(STUB)
        self.write_credentials("http://challtest:8055")
        (self.tmp / "check.yml").write_text(f"""
services:
  frontend:
    image: {STUB_IMAGE}
    command: ["python", "/stub.py"]
    volumes: ["{self.tmp}/stub.py:/stub.py:ro"]
  challtest:
    image: {CHALLTEST}
    command: ["-defaultIPv4", "127.0.0.1", "-defaultIPv6", "", "-http01", "", "-https01", "", "-tlsalpn01", "", "-doh", ""]
  pebble:
    image: {PEBBLE}
    command: ["-config", "test/config/pebble-config.json", "-dnsserver", "challtest:8053"]
    environment: ["PEBBLE_VA_NOSLEEP=1", "PEBBLE_WFE_NONCEREJECT=0"]
    depends_on: [challtest]
  https-acme:
    environment:
      - HTTPS_ACME_ARGS=--insecure --dnssleep 1{acme_args}
    volumes: ["{hook}:/acmebin/dnsapi/dns_challtest.sh:ro"]
    depends_on: [pebble]
""")

    def write_credentials(self, url: str) -> None:
        creds = self.tmp / "https-dns.env"
        creds.write_text(f"CHALLTEST_URL={url}\nUNUSED_TOKEN={SECRET}\n")
        creds.chmod(0o600)

    def env(self) -> dict[str, str]:
        return {
            **os.environ,
            "TENANT_NAME": self.project,
            "HTTPS_DOMAIN": self.domain,
            "HTTPS_DNS_PROVIDER": "dns_challtest",
            "HTTPS_DNS_ENV_FILE": str(self.tmp / "https-dns.env"),
            "HTTPS_PORT": str(self.port),
            "HTTPS_ACME_SERVER": "https://pebble:14000/dir",
        }

    def compose(
        self, *args: str, check: bool = True, timeout: int = 300
    ) -> subprocess.CompletedProcess[str]:
        cmd = [
            "docker",
            "compose",
            "-p",
            self.project,
            "--project-directory",
            str(COMPOSE_DIR),
            "-f",
            str(OVERLAY),
            "-f",
            str(self.tmp / "check.yml"),
            *args,
        ]
        return subprocess.run(
            cmd,
            env=self.env(),
            text=True,
            capture_output=True,
            check=check,
            timeout=timeout,
        )

    def record(self, name: str, ok: bool, detail: str = "") -> None:
        self.results.append({"check": name, "ok": ok, "detail": detail})
        print(
            f"{'PASS' if ok else 'FAIL'} {name}{': ' + detail if detail else ''}",
            flush=True,
        )
        if not ok:
            raise AssertionError(name)

    # ── probes ───────────────────────────────────────────────────────────
    def pebble_root(self) -> str:
        out = self.compose(
            "exec", "-T", "https-acme", "curl", "-fsSk", "https://pebble:15000/roots/0"
        ).stdout
        if "BEGIN CERTIFICATE" not in out:
            raise AssertionError("no Pebble root")
        return out

    def fetch(self, root: str, name: str = DOMAIN) -> tuple[str, str]:
        """GET / over verified TLS for name; returns (body, certificate serial)."""
        ctx = ssl.create_default_context(cadata=root)
        with socket.create_connection(("127.0.0.1", self.port), timeout=10) as raw:
            with ctx.wrap_socket(raw, server_hostname=name) as tls:
                cert = tls.getpeercert()
                assert cert, "the server sent no certificate"
                serial = str(cert["serialNumber"])
                tls.sendall(
                    f"GET / HTTP/1.1\r\nHost: {name}:{self.port}\r\nConnection: close\r\n\r\n".encode()
                )
                data = b""
                while chunk := tls.recv(65536):
                    data += chunk
        return data.decode(errors="replace").split("\r\n\r\n", 1)[-1], serial

    def wait_fetch(
        self,
        root: str,
        *,
        not_serial: str | None = None,
        seconds: int = 60,
        name: str = DOMAIN,
    ) -> tuple[str, str]:
        deadline, last = time.monotonic() + seconds, "nothing yet"
        while time.monotonic() < deadline:
            try:
                body, serial = self.fetch(root, name)
                if not_serial is None or serial != not_serial:
                    return body, serial
                last = f"still serving serial {serial}"
            except (OSError, ssl.SSLError) as exc:
                last = repr(exc)
            time.sleep(1)
        raise AssertionError(f"HTTPS fetch did not succeed: {last}")

    def key_curves(self, domain: str) -> tuple[str, str]:
        """(certificate, account) curves, read where https-acme keeps them."""
        out = self.compose(
            "exec",
            "-T",
            "https-acme",
            "sh",
            "-c",
            f"openssl x509 -in /edge/certs/{domain}/fullchain.pem -noout -text | grep 'ASN1 OID';"
            " openssl ec -in /acme.sh/ca/pebble*/dir/account.key -noout -text 2>/dev/null | grep 'ASN1 OID'",
        ).stdout.split()
        return out[2], out[5]

    # ── scenario ─────────────────────────────────────────────────────────
    def run(self) -> None:
        # Start the way installations did before TASK-5097. The "0" also leaves a
        # P-256 key made in advance, which the switch must not use.
        self.write_fixtures(
            " --keylength ec-256 --accountkeylength ec-256 --always-force-new-domain-key 0"
        )
        up = self.compose(
            "up", "-d", "--wait", "--wait-timeout", "240", check=False, timeout=360
        )
        if up.returncode != 0:
            print(
                self.compose(
                    "logs",
                    "--no-color",
                    "https-acme",
                    "https-edge",
                    "pebble",
                    check=False,
                ).stdout[-6000:]
            )
            self.record(
                "stack comes up healthy with an issued certificate",
                False,
                up.stderr[-800:],
            )
        self.record("stack comes up healthy with an issued certificate", True)

        root = self.pebble_root()
        body, serial = self.wait_fetch(root)
        self.record(
            "https-edge serves the frontend with a chain verified for the tenant name",
            body.startswith(MARKER)
            and f"{DOMAIN}:{self.port}" in body
            and body.endswith("https"),
            f"serial {serial}; body {body!r}",
        )

        curves = self.key_curves(DOMAIN)
        self.record(
            "starts with P-256 keys", curves == ("prime256v1",) * 2, str(curves)
        )
        self.write_fixtures()
        self.compose(
            "up", "-d", "--wait", "--wait-timeout", "120", "https-acme", timeout=180
        )
        logs = self.compose("logs", "--no-color", "https-acme").stdout
        _, again = self.wait_fetch(root)
        self.record(
            "restart keeps the valid certificate (no reissue)",
            again == serial and "Skipping" in logs,
            f"serial {again}",
        )
        curves = self.key_curves(DOMAIN)
        self.record(
            "the account moved to P-384, the certificate waits for its renewal",
            curves == ("prime256v1", "secp384r1"),
            str(curves),
        )

        renew = self.compose(
            "exec",
            "-T",
            "https-acme",
            "acme.sh",
            "--renew",
            "-d",
            DOMAIN,
            "--force",
            "--server",
            "https://pebble:14000/dir",
            "--insecure",
            "--dnssleep",
            "1",
            check=False,
            timeout=180,
        )
        self.record(
            "forced renewal succeeds",
            renew.returncode == 0,
            renew.stdout[-400:] if renew.returncode else "",
        )
        _, renewed = self.wait_fetch(root, not_serial=serial)
        self.record(
            "Traefik serves the renewed certificate without a restart",
            renewed != serial,
            f"{serial} -> {renewed}",
        )
        curves = self.key_curves(DOMAIN)
        self.record(
            "the renewed certificate has a P-384 key",
            curves == ("secp384r1",) * 2,
            str(curves),
        )

        logs = self.compose("logs", "--no-color", "https-acme", "https-edge").stdout
        self.record("no credential value in service logs", SECRET not in logs)

        # Name change whose issuance fails (the DNS hook cannot publish).
        self.domain = NEW_DOMAIN
        self.write_credentials("http://challtest:9")
        self.compose(
            "up", "-d", "--no-deps", "--force-recreate", "https-acme", timeout=120
        )
        deadline, state, stale = time.monotonic() + 90, "", True
        while time.monotonic() < deadline:
            logs = self.compose("logs", "--no-color", "https-acme").stdout
            state = self.health("https-acme")
            if "no certificate for " + NEW_DOMAIN in logs:
                try:
                    self.fetch(root, DOMAIN)
                except (OSError, ssl.SSLError):
                    stale = False
                    break
            time.sleep(2)
        self.record(
            "a failed name change is not healthy and stops serving the old certificate",
            state != "healthy" and not stale,
            f"health {state}; old certificate still served: {stale}",
        )

        self.write_credentials("http://challtest:8055")
        self.compose(
            "up",
            "-d",
            "--no-deps",
            "--force-recreate",
            "--wait",
            "--wait-timeout",
            "180",
            "https-acme",
            timeout=240,
        )
        body, _ = self.wait_fetch(root, name=NEW_DOMAIN)
        curves = self.key_curves(NEW_DOMAIN)
        self.record(
            "a new certificate has a P-384 key",
            curves == ("secp384r1",) * 2,
            str(curves),
        )
        listed = self.compose(
            "exec", "-T", "https-acme", "acme.sh", "--list", "--listraw"
        ).stdout
        self.record(
            "the new name is served and the old one is no longer renewed",
            f"{NEW_DOMAIN}:{self.port}" in body
            and NEW_DOMAIN in listed
            and DOMAIN not in listed.replace(NEW_DOMAIN, ""),
            listed.strip().replace("\n", " / "),
        )
        logs = self.compose("logs", "--no-color", "https-acme", "https-edge").stdout
        self.record("still no credential value in service logs", SECRET not in logs)

    def health(self, service: str) -> str:
        cid = self.compose("ps", "-q", service).stdout.strip()
        if not cid:
            return "absent"
        return subprocess.run(
            ["docker", "inspect", "-f", "{{.State.Health.Status}}", cid],
            text=True,
            capture_output=True,
        ).stdout.strip()

    def cleanup(self) -> None:
        self.compose(
            "down", "-v", "--remove-orphans", "--timeout", "5", check=False, timeout=180
        )
        left = subprocess.run(
            [
                "docker",
                "ps",
                "-aq",
                "--filter",
                f"label=com.docker.compose.project={self.project}",
            ],
            text=True,
            capture_output=True,
        ).stdout.strip()
        vols = subprocess.run(
            [
                "docker",
                "volume",
                "ls",
                "-q",
                "--filter",
                f"label=com.docker.compose.project={self.project}",
            ],
            text=True,
            capture_output=True,
        ).stdout.strip()
        for path in sorted(self.tmp.rglob("*"), reverse=True):
            path.unlink() if path.is_file() else path.rmdir()
        self.tmp.rmdir()
        print(
            f"cleanup: containers left={left or 'none'} volumes left={vols or 'none'}"
        )


def main() -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    parser.add_argument("--receipt", type=Path)
    args = parser.parse_args()
    check, ok = Check(), False
    started = time.time()
    try:
        check.run()
        ok = True
    except (
        AssertionError,
        subprocess.CalledProcessError,
        subprocess.TimeoutExpired,
    ) as exc:
        detail = getattr(exc, "stderr", "") or str(exc)
        print(f"FAILED: {detail}"[-2000:], file=sys.stderr)
    finally:
        check.cleanup()
    receipt = {
        "check": "https-overlay",
        "project": check.project,
        "ok": ok,
        "seconds": round(time.time() - started),
        "results": check.results,
    }
    if args.receipt:
        args.receipt.write_text(json.dumps(receipt, indent=2) + "\n")
    print(json.dumps({"ok": ok, "passed": sum(r["ok"] for r in check.results)}))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
