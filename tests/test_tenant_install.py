"""TASK-2505: install.sh must work with the shipped manifest template.

Runs the real deploy/install.sh against a local clone that carries the current
tenant.env.example, with stub docker/bootstrap. INSTALL_TEST_BASH selects the
shell (e.g. a Bash 3.2 binary, as on macOS); it defaults to `bash`.
"""

import base64
import hashlib
import json
import os
import pty
import re
import select
import shutil
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"
BASH = os.environ.get("INSTALL_TEST_BASH", "bash")


# A public export ships the pins its release's pin commit fills in blank
# (TASK-2589), so fixtures give each blank pin a published-shape digest.
_PIN_PACKAGES = {
    "TENANT_FRONTEND": "frontend",
    "POCKET": "pocket-tts",
    "MOSHI": "moshi-server",
}


def fill_blank_pins(text: str) -> str:
    def fill(match: "re.Match[str]") -> str:
        key = match[1]
        name = _PIN_PACKAGES.get(key, key.lower().replace("_", "-"))
        digest = hashlib.sha256(key.encode()).hexdigest()
        return f"{key}_IMAGE_REF=ghcr.io/bawthub/public-{name}@sha256:{digest}"

    return re.sub(r"^([A-Z_]+)_IMAGE_REF=$", fill, text, flags=re.M)


BOOTSTRAP_STUB = """#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
echo "$*" >> "$here/../../bootstrap-calls"
echo "${BAWTHUB_IMAGE_MIRROR:-none}" >> "$here/../../bootstrap-mirror"
if [[ "$1" == paths ]]; then
  name="$(sed -n 's/^TENANT_NAME=//p' "$here/tenant.env" | tail -n 1)"; name="${name:-sample}"
  printf 'TENANT_NAME=%s\\nPROJECT=%s\\nSECRETS_DIR=%s\\nMANIFEST=%s/tenant.env\\nDEPLOY_DIR=%s\\n' "$name" "$name" "${FAKE_SECRETS:-$here}" "$here" "$here"
  # Like the real bootstrap: the sourced manifest plus inherited environment.
  (set -a; source "${TENANT_ENV:-$here/tenant.env}"; printf 'AUTH_SESSIONS=%s\\n' "${BAWTHUB_AUTH_SESSIONS:-}"
   printf 'PASSKEY_DOMAIN=%s\\nAUTH_URL=%s\\nPUBLIC_ORIGIN=%s\\nAGENT_ORIGIN=%s\\nHTTPS_DOMAIN=%s\\nFRONTEND_HOST=%s\\n' \\
     "${BAWTHUB_AUTH_PASSKEY_DOMAIN:-}" "${BAWTHUB_AUTH_URL:-}" "${LLM_BAWT_PUBLIC_ORIGIN:-}" \\
     "${AGENT_ORIGIN:-}" "$(printf '%s' "${HTTPS_DOMAIN:-}" | tr '[:upper:]' '[:lower:]')" "${FRONTEND_HOST:-}"
   recorded=""; [[ ! -f "${FAKE_SECRETS:-$here}/.access" ]] || recorded="$(cat "${FAKE_SECRETS:-$here}/.access")"
   printf 'ACCESS=%s\\nRECORDED_ACCESS=%s\\n' "${ACCESS:-}" "$recorded")
  exit 0
fi
echo 'bootstrap detail: {"internal":"not for the progress screen"}'
echo 'bootstrap: @step Preparing BawtHub' >&2
if [[ "${FAKE_BOOTSTRAP_FAIL:-0}" == 1 ]]; then
  echo 'Database could not start: disk is full' >&2
  exit 9
fi
if [[ "${FAKE_PART_FAIL:-0}" == 1 && ( "$1" == update || ( "$1" == up && -z "${BAWTHUB_GOING_BACK:-}" ) ) ]]; then
  echo '  a normal log line' >&2
  echo 'bootstrap: @failed The maintenance service (ops-reconciler) did not start: mixed versions' >&2
  echo "bootstrap: @failed-next Running this again won't help." >&2
  echo 'bootstrap: core services did not become healthy' >&2
  [[ "$1" == up ]] || exit 5
  exit 1
fi
if [[ "${FAKE_BOOTSTRAP_DIE:-0}" == 1 ]]; then
  echo ' a normal log line' >&2
  echo 'bootstrap: port 3000 is taken' >&2
  exit 1
fi
# The core fails its first FAKE_CORE_FAIL starts, whatever the settings.
if [[ "$1" == up ]] && (( $(grep -cx up "$here/../../bootstrap-calls") <= ${FAKE_CORE_FAIL:-0} )); then
  echo 'bootstrap: @core-failed app' >&2
  exit 1
fi
# A main part will not download for the first FAKE_CORE_DOWNLOAD starts.
if [[ "$1" == up ]] && (( $(grep -cx up "$here/../../bootstrap-calls") <= ${FAKE_CORE_DOWNLOAD:-0} )); then
  echo 'bootstrap: @core-download app' >&2
  echo 'bootstrap: @failed A main part of BawtHub (app) could not be downloaded: not found' >&2
  echo 'bootstrap: @failed-next Check your internet connection, then run the same command again.' >&2
  exit 1
fi
if [[ -n "${FAKE_BAD_PORT:-}" && "$1" == up ]] && grep -qx "FRONTEND_PORT=$FAKE_BAD_PORT" "$here/tenant.env"; then
  echo "port $FAKE_BAD_PORT is taken" >&2
  exit 9
fi
if [[ "${FAKE_OPTIONAL_FAIL:-0}" == 1 && "$1" == up ]] && ! grep -qx 'VOICE=off' "$here/tenant.env"; then
  echo 'voice image could not be downloaded' >&2
  exit 9
fi
if [[ "$1" == update ]]; then
  # Applies the installer's KEY FROM TO plan like the real updater.
  cp "$3" "$here/../../update-plan"
  printf '%s\\n' "${BAWTHUB_UPDATE_PRUNE:-}" > "$here/../../update-prune"
  if [[ -n "${FAKE_DB_COPY:-}" ]]; then
    mkdir -p "$here/.update/databases/sample/$FAKE_DB_COPY"
    first="$here/.update/databases/sample/first-copy"
    [[ -f "$first" ]] || printf '%s\\n' "$here/.update/databases/sample/$FAKE_DB_COPY" > "$first"
  fi
  if [[ -n "${FAKE_UPDATE_REFUSED:-}" ]]; then echo "bootstrap: $FAKE_UPDATE_REFUSED" >&2; exit 1; fi
  rc="${FAKE_UPDATE_RC:-0}"
  # Exit 5 (manifest restored, caller recovers) only when the caller asked.
  [[ "$rc" != 5 || "${BAWTHUB_UPDATE_RECOVERY:-}" == caller ]] || rc=4
  if [[ "$rc" == 0 ]]; then
    while read -r key from to; do
      awk -v k="$key" -v v="$to" '$0 ~ "^" k "=" {print k "=" v; s=1; next} {print} END {if (!s) print k "=" v}' \\
        "$here/tenant.env" > "$here/tenant.env.tmp" && mv "$here/tenant.env.tmp" "$here/tenant.env"
    done < "$3"
  fi
  # A power cut after the new pins were written and before anything started.
  if [[ -n "${FAKE_UPDATE_CUT_OFF:-}" ]]; then
    kill -9 "$(cat "$here/../.bawthub-swap/pid")"; exit 1
  fi
  echo "bootstrap: @ready http://localhost:3000" >&2
  exit "$rc"
fi
if [[ "$1" == up ]]; then
  # Which release's files were in place when up ran (TASK-2917).
  { cat "$here/../.bawthub-release" 2>/dev/null || git -C "$here/.." rev-parse HEAD 2>/dev/null || echo none; } \\
    >> "$here/../../bootstrap-release"
  # Installer must never pass its piped script or prompt input to bootstrap.
  if IFS= read -r unexpected; then echo "UNEXPECTED STDIN: $unexpected"; exit 12; fi
  port="$(sed -n 's/^FRONTEND_PORT=//p' "$here/tenant.env" | tail -n 1)"
  host="$(sed -n 's/^FRONTEND_HOST=//p' "$here/tenant.env" | tail -n 1)"
  access="$(sed -n 's/^ACCESS=//p' "$here/tenant.env" | tail -n 1)"
  [[ -n "$access" || ! -f "$here/.access" ]] || access="$(< "$here/.access")"
  access="${access:-signin}"
  sessions="$(set -a; source "$here/tenant.env"; printf '%s' "${BAWTHUB_AUTH_SESSIONS:-}")"
  [[ -n "$sessions" || "$access" != signin ]] || sessions=on
  echo "bootstrap: @access $access" >&2
  echo "bootstrap: @sessions ${sessions:-off}" >&2
  [[ -z "${FAKE_COMPUTER_ACCESS:-}" ]] || echo "bootstrap: @computer-access $FAKE_COMPUTER_ACCESS" >&2
  https_domain="$(sed -n 's/^HTTPS_DOMAIN=//p' "$here/tenant.env" | tail -n 1)"
  https_port="$(sed -n 's/^HTTPS_PORT=//p' "$here/tenant.env" | tail -n 1)"
  [[ "${https_port:-443}" != 443 ]] || https_port=""
  if [[ "${FAKE_NO_CERT:-0}" == 1 && -n "$https_domain" ]]; then
    echo "bootstrap: no HTTPS certificate for $https_domain yet; see: docker logs sample-https-acme" >&2
    exit 1
  fi
  if [[ "${FAKE_HTTPS_PULL_FAIL:-0}" == 1 && -n "$https_domain" ]]; then
    echo "bootstrap: could not download BawtHub's images" >&2
    exit 1
  fi
  if [[ -n "$https_domain" ]]; then echo "bootstrap: @ready https://$https_domain${https_port:+:$https_port}" >&2
  else echo "bootstrap: @ready http://${host:-localhost}:${port:-3000}" >&2; fi
  if [[ "${FAKE_SETUP:-0}" == 1 ]]; then
    (umask 077; printf 'sample-once-code\\n' > "$here/.owner-setup-code")
    chmod "${FAKE_CODE_MODE:-600}" "$here/.owner-setup-code"
    echo "bootstrap: @setup-code-file $here/.owner-setup-code" >&2
  fi
  if [[ "${FAKE_LEGACY:-0}" == 1 ]]; then
    echo 'bootstrap: sign-in: open http://localhost:3000/setup and enter setup code sample-legacy-code to create the owner account (it works once)' >&2
  fi
fi
"""


class InstallTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        src = self.root / "src"
        (src / "deploy").mkdir(parents=True)
        shutil.copy(DEPLOY / "install.sh", src / "deploy/install.sh")
        shutil.copy(DEPLOY / "tenant.env.example", src / "deploy/tenant.env.example")
        shutil.copy(
            DEPLOY / "make-release-bundle.sh", src / "deploy/make-release-bundle.sh"
        )
        shutil.copy(DEPLOY / "install.ps1", src / "deploy/install.ps1")
        example = src / "deploy/tenant.env.example"
        example.write_text(
            fill_blank_pins(example.read_text()).replace(
                "TENANT_NAME=bawthub", "TENANT_NAME=sample"
            )
        )
        self._exe(src / "deploy/bootstrap.sh", BOOTSTRAP_STUB)
        helpers = src / "deploy/compose/https"
        helpers.mkdir(parents=True)
        for file in ("managed-name.sh", "device-id.sh", "managed-job.py"):
            shutil.copy(DEPLOY / "compose/https" / file, helpers / file)
        git = [
            "git",
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.com",
            "-C",
            str(src),
        ]
        subprocess.run(git[:5] + ["init", "-q", "-b", "main", str(src)], check=True)
        subprocess.run(git + ["add", "-A"], check=True)
        subprocess.run(git + ["commit", "-qm", "fixture"], check=True)
        self.src = src
        self.dir = self.root / "home/bawthub"
        self.env_file = self.dir / "deploy/tenant.env"
        self.bin = self.root / "bin"
        self.bin.mkdir()
        # No GPU by default, whatever the test host has; fake_gpu() overrides.
        self._exe(self.bin / "nvidia-smi", "#!/bin/sh\nexit 9\n")
        self._exe(
            self.bin / "docker",
            """#!/bin/sh
printf '%s\\n' "$*" >> "$HOME/docker-calls"
case "$*" in
  info)
    if [ "${FAKE_DOCKER_DENIED:-0}" = 1 ]; then echo 'permission denied while trying to connect to the Docker daemon socket' >&2; exit 1; fi
    [ "${FAKE_DOCKER_DOWN:-0}" != 1 ] ;;
  'compose version') [ "${FAKE_COMPOSE_MISSING:-0}" != 1 ] ;;
  'info --format {{.MemTotal}}') printf '%s\\n' "${FAKE_MEMORY:-8589934592}" ;;
  'info --format {{.SecurityOptions}}')
    if [ "${FAKE_ROOTLESS:-0}" = 1 ]; then echo '[name=seccomp name=rootless]'; else echo '[name=seccomp]'; fi ;;
  'info --format {{.NCPU}}') printf '%s\\n' "${FAKE_NCPU:-8}" ;;
  'info --format {{.Architecture}}') printf '%s\\n' "${FAKE_ARCH:-x86_64}" ;;
  'info --format {{.OSType}}/{{.Architecture}}') printf 'linux/%s\\n' "${FAKE_ARCH:-x86_64}" ;;
  'info --format {{range .DiscoveredDevices}}'*) printf '%s\\n' "${FAKE_CDI_DEVICES:-}" ;;
  'info --format {{.DockerRootDir}}') printf '%s\\n' "${FAKE_DOCKER_ROOT:-}" ;;
  'context inspect --format {{.Endpoints.docker.Host}}') printf '%s\\n' "${FAKE_DOCKER_ENDPOINT:-unix:///var/run/docker.sock}" ;;
  'info --format {{.Driver}}') printf '%s\\n' "${FAKE_DOCKER_DRIVER:-overlay2}" ;;
  'info --format {{.DriverStatus}}') printf '%s\\n' "${FAKE_DOCKER_DRIVER_STATUS:-[[Backing Filesystem extfs]]}" ;;
  'info --format {{.OperatingSystem}}') printf '%s\\n' "${FAKE_DOCKER_OS:-Ubuntu 24.04 LTS}" ;;
  'ps --format {{.Ports}}') printf '%s\\n' "${FAKE_PUBLISHED_PORTS:-}" ;;
  'ps --filter name=^'*'-https-edge$ --format {{.Ports}}') printf '%s\\n' "${FAKE_OWN_PORTS:-}" ;;
  'ps --all --quiet --filter label=com.docker.compose.project='*|\
  'volume ls --quiet --filter label=com.docker.compose.project='*|\
  'network ls --quiet --filter label=com.docker.compose.project='*)
    if [ "$*" = "${FAKE_OCCUPIED_RESOURCE:-}" ]; then echo protected-resource; fi ;;
  'ps -a --format '*) printf '%s\\n' "${FAKE_CONTAINER_INVENTORY:-}" ;;
  'volume ls -q --filter name='*) printf '%s\\n' "${FAKE_VOLUME_INVENTORY:-}" ;;
  'ps -aq --filter label=com.docker.compose.project=sample')
    # Removal works unless FAKE_STUCK_CONTAINER keeps one behind.
    if [ "${FAKE_STUCK_CONTAINER:-0}" = 1 ] || ! grep -q '^rm -f sample-container$' "$HOME/docker-calls"; then
      echo sample-container
    fi ;;
  'ps --filter label=com.docker.compose.project=sample --filter label=com.docker.compose.service='*' --format {{.Image}}')
    # FAKE_RUNS_PINS: app and frontend run what the settings pin.
    case "$*" in *service=app*) key=APP_IMAGE_REF ;; *) key=TENANT_FRONTEND_IMAGE_REF ;; esac
    [ "${FAKE_RUNS_PINS:-0}" != 1 ] || sed -n "s/^$key=//p" "$BAWTHUB_DIR/deploy/tenant.env" ;;
  # A running container that mounts deploy/compose/forward.cjs and holds FAKE_HELD.
  'ps -q --filter label=com.docker.compose.project=sample') [ -z "${FAKE_HELD:-}" ] || echo held-container ;;
  'inspect --format '*.Mounts*) echo "held-container|/host_mnt$BAWTHUB_DIR/deploy/compose/forward.cjs|/opt/forward.cjs" ;;
  'exec held-container cat /opt/forward.cjs') printf '%s\\n' "$FAKE_HELD" ;;
  'ps -q --filter label=com.docker.compose.project='*) [ "${FAKE_RUNNING:-0}" = 1 ] && echo running-container ;;
  # FAKE_FRONTEND: the web container's state; it carries the setup code.
  'ps -a --no-trunc --quiet --filter label=com.docker.compose.project=sample --filter label=com.docker.compose.service=frontend '*)
    [ -z "${FAKE_FRONTEND:-}" ] || echo web-container ;;
  'inspect --format {{.State.Status}}|'*)
    printf '%s\\n' "$FAKE_FRONTEND|3000" "AGENT_ORIGIN=${FAKE_ORIGIN:-http://localhost:3000}" BAWTHUB_AUTH_SESSIONS=on \\
      "BAWTHUB_AUTH_URL=${FAKE_ORIGIN:-http://localhost:3000}" BAWTHUB_OWNER_SETUP_CODE=SAMP-CODE ;;
  'ps -a --no-trunc --format {{.Image}}') printf '%s\\n' "${FAKE_IN_USE_REF:-}" ;;
  'ps -aq '*'service=agent-bridge') [ -z "${FAKE_BRIDGE_KEY:-}" ] || echo sample-bridge ;;
  'cp sample-bridge:/home/bridge/.ssh/id_'*'.pub -')
    f="${2##*/}"; d="$(mktemp -d)"; printf 'some-type %s%s bots\\n' "$FAKE_BRIDGE_KEY" "${f%.pub}" > "$d/$f"
    tar -C "$d" -cf - "$f"; rm -rf "$d" ;;
  'image ls --no-trunc --quiet '*) for id in ${FAKE_IMAGE_IDS:-}; do echo "$id"; done ;;
  'image inspect --format {{.Id}} '*)
    # FAKE_IMAGE_MAP: space-separated ref=id pairs.
    for pair in ${FAKE_IMAGE_MAP:-}; do
      [ "${pair%%=*}" = "$5" ] && echo "${pair#*=}"
    done
    exit 0 ;;
  'volume ls -q --filter label=com.docker.compose.project=sample') echo sample-volume ;;
  # FAKE_WORKER: a finished host job's container, which holds the receipt volume.
  'ps -aq --filter label=com.docker.compose.project=llm-bawt-ops-worker --filter volume=sample-ops-receipts')
    [ -z "${FAKE_WORKER:-}" ] || echo "$FAKE_WORKER" ;;
  'volume rm sample-volume')
    if [ -n "${FAKE_WORKER:-}" ] && ! grep -q "^rm -f $FAKE_WORKER\\$" "$HOME/docker-calls"; then
      echo "volume is in use - [$FAKE_WORKER]" >&2; exit 1
    fi ;;
  'network ls -q --filter label=com.docker.compose.project=sample') echo sample-network ;;
  'ps -a --filter label=com.docker.compose.project --format '*)
    if [ "${FAKE_SHARED_CHECKOUT:-0}" = 1 ]; then
      echo "other|$BAWTHUB_DIR/deploy/compose/docker-compose.base.yml|$BAWTHUB_DIR"
    fi ;;
  'run -d --name '*)
    # registry:2 creates its storage layout on start.
    for a in "$@"; do
      case "$a" in *:/var/lib/registry) mkdir -p "${a%:/var/lib/registry}/docker/registry/v2" ;; esac
    done
    echo fake-registry ;;
  # FAKE_NO_VOLUME: the app's settings volume is gone. FAKE_KEY_SAVED: the
  # recovery keys the owner confirmed saving, as recorded in that volume.
  'volume inspect '*_app-config) [ "${FAKE_NO_VOLUME:-0}" != 1 ] ;;
  'run --rm '*' /data/backup-key-saved')
    [ -n "${FAKE_KEY_SAVED:-}" ] || exit 1
    printf '%s\\n' "$FAKE_KEY_SAVED" ;;
  'run --rm '*crane*)
    # The containerised crane: drop docker's arguments up to the image.
    while [ "$#" -gt 0 ]; do
      case "$1" in *go-containerregistry/crane*) shift; break ;; esac
      shift
    done
    exec crane "$@" ;;
  *' python -m llm_bawt.seeding.preset_cli '*)
    # Images from before presets have no CLI (FAKE_PRESETS unset).
    [ "${FAKE_PRESETS:-0}" = 1 ] || exit 1
    printf '%s\\n' "$*" >> "$HOME/preset-calls"
    case "$*" in
      *' import -') cat > "$HOME/preset-import"; [ "${FAKE_PRESET_IMPORT_FAIL:-0}" != 1 ] ;;
      *' list') printf '\\n  Starter lineup\\n   1) [x] Helper - Everyday assistant\\n   2) [ ] Critic - Review\\n' ;;
      *' select 9') echo 'preset_cli: no preset number 9' >&2; exit 2 ;;
      *' select '*) echo 'Saved: Critic' ;;
    esac ;;
  'logs bawthub-bundle-registry-'*)
    # The pinned registry logs its bind only after a successful listen.
    n=$(grep -c '^run -d --name bawthub-bundle-registry-' "$HOME/docker-calls")
    port=$(grep '^run -d --name bawthub-bundle-registry-' "$HOME/docker-calls" | tail -n 1 \
      | sed -n 's/.*REGISTRY_HTTP_ADDR=127\\.0\\.0\\.1:\\([0-9]*\\).*/\\1/p')
    last=$(grep '^run -d --name bawthub-bundle-registry-' "$HOME/docker-calls" | tail -n 1)
    # FAKE_DAEMON_LOG_DRIVER=none: the daemon default hides logs unless the
    # container chose its own driver.
    if [ "${FAKE_DAEMON_LOG_DRIVER:-}" = none ] && ! printf '%s' "$last" | grep -q -- '--log-driver local'; then
      exit 0
    fi
    if [ "$n" -gt "${FAKE_REGISTRY_BUSY:-0}" ] && [ "$n" -gt "${FAKE_REGISTRY_SQUATTED:-0}" ]; then
      echo "time=t level=info msg=\\"listening on 127.0.0.1:$port\\" service=registry"
    else
      echo "time=t level=fatal msg=\\"listen tcp 127.0.0.1:$port: bind: address already in use\\""
    fi ;;
  'exec bawthub-bundle-registry-'*)
    # FAKE_REGISTRY_BUSY: that many starts find their port taken and exit.
    # FAKE_REGISTRY_SQUATTED: that many find it taken by a service that itself
    # answers /v2/ while the new registry is still starting.
    n=$(grep -c '^run -d --name bawthub-bundle-registry-' "$HOME/docker-calls")
    [ "$n" -gt "${FAKE_REGISTRY_BUSY:-0}" ] || [ "$n" -le "${FAKE_REGISTRY_SQUATTED:-0}" ] ;;
  'inspect -f {{.State.Running}} bawthub-bundle-registry-'*)
    n=$(grep -c '^run -d --name bawthub-bundle-registry-' "$HOME/docker-calls")
    since=$(awk '/^run -d --name bawthub-bundle-registry-/ {c = 0} /^inspect -f/ {c++} END {print c}' "$HOME/docker-calls")
    if [ "$n" -le "${FAKE_REGISTRY_BUSY:-0}" ]; then echo false
    elif [ "$n" -le "${FAKE_REGISTRY_SQUATTED:-0}" ] && [ "$since" -gt 1 ]; then echo false
    else echo true; fi ;;
  'exec '*) exit 0 ;;
  'port '*) echo 127.0.0.1:41234 ;;
esac
""",
        )
        self._exe(self.bin / "curl", "#!/bin/sh\nexit 0\n")
        self._exe(self.bin / "sync", "#!/bin/sh\nexit 0\n")
        real_df = shutil.which("df") or "/bin/df"
        self._exe(
            self.bin / "df",
            "#!/bin/sh\n"
            "for last; do :; done\n"
            'if [ -n "${FAKE_DOCKER_DISK_KB:-}" ] && [ "$last" = "${FAKE_DOCKER_ROOT:-}" ]; then\n'
            "  echo 'Filesystem 1024-blocks Used Available Capacity Mounted'\n"
            '  echo "images 0 0 $FAKE_DOCKER_DISK_KB 0% /images"\n'
            "  exit 0\n"
            "fi\n"
            'if [ -n "${FAKE_DISK_KB:-}" ]; then\n'
            "  echo 'Filesystem 1024-blocks Used Available Capacity Mounted'\n"
            '  echo "fake 0 0 $FAKE_DISK_KB 0% /"\n'
            "  exit 0\n"
            "fi\n"
            f'exec {real_df} "$@"\n',
        )
        self._exe(
            self.bin / "crane",
            # A registry serves an image once it was copied there.
            '#!/bin/sh\necho "$*" >> "$HOME/crane-calls"\n'
            '[ "$1" != digest ] || ! grep -q "^copy .* ${2%@*}$" "$HOME/crane-calls"'
            ' || echo "${2##*@}"\n',
        )
        # macOS hostname has no -I; the installer must still print its URL.
        self._exe(self.bin / "hostname", "#!/bin/sh\nexit 1\n")
        # TASK-3319: a finished install opens the setup link in a browser; a
        # test run must never open a real window on the test host's desktop.
        for opener in ("xdg-open", "open"):
            self._exe(self.bin / opener, '#!/bin/sh\necho "$*" >> "$HOME/opened"\n')
        # Synthetic Linux listener tables: the test host's own listeners (a live
        # app on 8642, say) must not decide these results.
        self.proc_net = self.root / "proc-net"
        self.proc_net.mkdir()
        for table in ("tcp", "tcp6"):
            self.write_listeners(table)

    @staticmethod
    def _exe(path: Path, text: str) -> None:
        path.write_text(text)
        path.chmod(path.stat().st_mode | stat.S_IXUSR)

    def write_listeners(self, table: str, *rows: tuple[int, str]) -> None:
        """Write a /proc/net/<table> fixture; rows are (port, hex TCP state)."""
        header = "  sl  local_address rem_address   st tx_queue rx_queue\n"
        lines = [
            f"{i:4}: 0100007F:{port:04X} 00000000:0000 {state} 00000000:00000000\n"
            for i, (port, state) in enumerate(rows)
        ]
        (self.proc_net / table).write_text(header + "".join(lines))

    def install_env(self, **extra: str):
        env = {
            k: v
            for k, v in os.environ.items()
            # TASK-3319: no desktop session, so no browser opens.
            # XDG_CONFIG_HOME would put the config outside the test's home.
            if k
            not in (
                "GH_TOKEN",
                "DOCKER_HOST",
                "DISPLAY",
                "WAYLAND_DISPLAY",
                "XDG_CONFIG_HOME",
            )
        }
        env.update(
            PATH=f"{self.bin}{os.pathsep}{env['PATH']}",
            HOME=str(self.root / "home"),
            BAWTHUB_DIR=str(self.dir),
            BAWTHUB_REPO=str(self.src),
            BAWTHUB_REF="main",
            BAWTHUB_PROC_NET=str(self.proc_net),
            # The free name is on by default; tests opt in to a stub broker.
            BAWTHUB_LAN_NAME_API="",
            # TASK-2924: no real update runner on the test machine.
            UPDATE_RUNNER="0",
        )
        env.update(extra)
        return env

    def run_install(self, *args: str, **extra: str):
        return subprocess.run(
            [BASH, str(self.src / "deploy/install.sh"), *args],
            env=self.install_env(**extra),
            capture_output=True,
            start_new_session=True,  # no terminal, so no questions
            text=True,
            timeout=60,
        )

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_managed_https_enrollment_keeps_the_name_after_ip_change(self):
        name = f"i-{'a' * 32}.names.example.test"
        self._exe(
            self.bin / "ip",
            '#!/bin/sh\nprintf "1.1.1.1 dev eth0 src %s\\n" "${FAKE_LAN_IP:-192.168.1.7}"\n',
        )
        self._exe(
            self.bin / "systemctl",
            '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/lan-timer-calls"\n',
        )
        self._exe(self.bin / "curl", self.broker_curl(name))
        result = self.run_install(
            "install",
            "--core-only",
            "--managed-https",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"Open: https://{name}\n", result.stdout)
        self.assertIn("HTTPS_DNS_PROVIDER=dns_bawthub", self.env_file.read_text())
        identity = self.dir / "deploy/.lan-name"
        self.assertEqual(stat.S_IMODE(identity.stat().st_mode), 0o600)
        bearer = identity.read_text().splitlines()[1]
        rendered_timer = (
            self.root / "home/.config/systemd/user/com.bawthub.lan-name.sample.timer"
        )
        self.assertIn("OnUnitActiveSec=300s", rendered_timer.read_text())
        # Run the actual job command with a different host LAN address.
        refreshed = subprocess.run(
            [
                BASH,
                str(self.dir / "deploy/compose/https/managed-name.sh"),
                str(identity),
                "",
                str(self.env_file),
            ],
            env=self.install_env(FAKE_LAN_IP="192.168.1.8"),
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertEqual(refreshed.returncode, 0, refreshed.stderr)
        self.assertEqual(refreshed.stdout.strip(), name)
        self.assertIn("publishing 192.168.1.7", result.stderr)
        self.assertIn("full-tunnel VPN", result.stderr)
        self.assertNotIn("publishing", refreshed.stderr)
        calls = (self.root / "home/lan-http-calls").read_text()
        self.assertEqual(calls.count("--request POST"), 1)
        self.assertIn("--request PUT", calls)
        self.assertIn("192.168.1.8", calls)
        self.assertNotIn(bearer, calls + result.stdout + result.stderr)
        self.assertEqual(identity.read_text().splitlines()[2], name)
        # A rename that never reached the settings leaves their name an earlier
        # one; its address must still follow this computer.
        api = identity.read_text().splitlines()[0]
        renamed = f"{api}\n{bearer}\nnew-name.names.example.test\n{name}\n"
        identity.write_text(renamed)
        again = subprocess.run(
            refreshed.args,
            env=self.install_env(FAKE_LAN_IP="192.168.1.20"),
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn("192.168.1.20", self.broker_calls())
        self.assertEqual(identity.read_text(), renamed)

    def stub_broker(self, *, refuse: bool = False, friendly: bool = False) -> str:
        """Stub the host route, timers and broker; returns the name it grants."""
        name = f"i-{'b' * 32}.names.example.test"
        self._exe(
            self.bin / "ip",
            '#!/bin/sh\nprintf "1.1.1.1 dev eth0 src 192.168.1.7\\n"\n',
        )
        self._exe(
            self.bin / "systemctl",
            '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/lan-timer-calls"\n',
        )
        self._exe(
            self.bin / "curl", self.broker_curl(name, refuse=refuse, friendly=friendly)
        )
        return name

    @staticmethod
    def broker_curl(name: str, *, refuse: bool = False, friendly: bool = False) -> str:
        """A curl stub for the name service. Without `friendly` it predates
        friendly names (no availability route), so installs keep `name`."""
        if refuse:
            reply = 'printf "curl: (22) The requested URL returned error: 503\\n" >&2\nexit 22\n'
        else:
            names = (
                'printf \'{"label":"%s","name":"%s.names.example.test","available":true}\' '
                '"${last##*/}" "${last##*/}"'
                if friendly
                else "exit 22"
            )
            reply = (
                # Asks for the status code only.
                'case " $* " in *" --request DELETE "*) printf 200; exit ;; esac\n'
                "for a; do last=$a; done\n"
                'current=$(cat "$HOME/lan-current" 2>/dev/null || echo ' + name + ")\n"
                'case "$last" in\n'
                f"  */v1/names/*) {names} ;;\n"
                "  */name)\n"
                '    label=$(printf "%s" "$*" | sed -n \'s/.*"label":"\\([a-z0-9-]*\\)".*/\\1/p\')\n'
                '    printf "%s.names.example.test" "$label" > "$HOME/lan-current"\n'
                '    printf "HTTP/2 200\\r\\nX-BawtHub-Lan-Name: %s.names.example.test\\r\\n'
                'X-BawtHub-Lan-Aliases: %s\\r\\n\\r\\n{}\\n200" "$label" "$current" ;;\n'
                '  *) printf "HTTP/2 200\\r\\nX-BawtHub-Lan-Name: %s\\r\\n\\r\\n{}\\n200" "$current" ;;\n'
                "esac\n"
            )
        return (
            # The installed BawtHub itself answers, and is no call to the service.
            '#!/bin/sh\ncase "$*" in *" http://localhost:"*/api/health) exit 0 ;; esac\n'
            'printf "%s\\n" "$*" >> "$HOME/lan-http-calls"\n'
            'case " $* " in *" --config - "*) cat >/dev/null ;; esac\n' + reply
        )

    def broker_calls(self) -> str:
        calls = self.root / "home/lan-http-calls"
        return calls.read_text() if calls.exists() else ""

    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux host route fixture")
    def test_daily_new_name_limit_says_when_to_retry(self):
        self._exe(
            self.bin / "ip",
            '#!/bin/sh\nprintf "1.1.1.1 dev eth0 src 192.168.1.7\\n"\n',
        )
        self._exe(
            self.bin / "curl",
            "#!/bin/sh\ncat >/dev/null\n"
            'printf "HTTP/2 429\\r\\nRetry-After: 61091\\r\\n\\r\\n{\\"error\\":\\"try_later\\"}\\n429"\n',
        )
        result = subprocess.run(
            [
                BASH,
                str(self.src / "deploy/compose/https/managed-name.sh"),
                str(self.root / "home/.lan-name"),
                "https://broker.example.test",
            ],
            env=self.install_env(),
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertEqual(result.returncode, 75)
        self.assertIn("only a few new names per day", result.stderr)
        # A time, not a wait: the installer shows this again on later days.
        found = re.search(r"Try again after @(\d+)\.", result.stderr)
        assert found
        self.assertAlmostEqual(int(found[1]) - time.time(), 61091 + 59, delta=30)
        self.assertNotIn("did not update DNS", result.stderr)

    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux host route fixture")
    def test_daily_limit_is_said_once_with_a_command_that_runs(self):
        # TASK-3851: the name looks free, then the service turns the network away.
        self.stub_broker(friendly=True)
        self._exe(
            self.bin / "curl",
            '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/lan-http-calls"\n'
            "for a; do last=$a; done\n"
            'case " $* " in *" --config - "*) cat >/dev/null ;; esac\n'
            'case "$last" in\n'
            '  */v1/names/*) printf \'{"name":"%s.names.example.test","available":true}\' "${last##*/}" ;;\n'
            '  *) printf "HTTP/2 429\\r\\nRetry-After: 61091\\r\\n\\r\\n{}\\n429" ;;\n'
            "esac\n",
        )
        result = self.run_install(
            "install",
            "--core-only",
            "--name",
            "hub",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
            TZ="America/New_York",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        shown = result.stdout + result.stderr
        self.assertEqual(shown.count("only a few new names per day"), 1, shown)
        when = r"[A-Z][a-z]{2} \d+ at \d+:\d\d [AP]M E[SD]T"
        self.assertRegex(result.stdout, rf"Try again after {when}\. \(Tried {when}\.\)")
        self.assertNotIn(" hours", result.stdout)
        self.assertIn(
            f'bash "{self.dir}/deploy/install.sh" configure --retry-address',
            result.stdout,
        )
        self.assertTrue((self.dir / "deploy/install.sh").is_file())
        self.assertEqual(self.broker_calls().count("--request POST"), 1)
        # TASK-5036: a refused retry also prints the end of its log.
        again = self.run_install(
            "configure",
            "--retry-address",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
            TZ="America/New_York",
        )
        self.assertNotEqual(again.returncode, 0)
        self.assertRegex(again.stderr, rf"Try again after {when}\.")
        self.assertNotRegex(again.stderr, r"@\d{9}")

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_an_install_that_cannot_ask_takes_no_name(self):
        self.stub_broker(friendly=True)
        result = self.run_install(
            "install", "--core-only", BAWTHUB_LAN_NAME_API="https://broker.example.test"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.broker_calls(), "")
        self.assertNotIn("dns_bawthub", self.env_file.read_text())
        self.assertIn("Open: http://", result.stdout)
        self.assertIn(
            f'bash "{self.dir}/deploy/install.sh" configure --managed-https',
            result.stdout,
        )

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_free_name_uses_8443_when_443_is_taken(self):
        self.stub_broker(friendly=True)
        name = "hub.names.example.test"
        self.write_listeners("tcp", (443, "0A"))
        result = self.run_install(
            "install",
            "--core-only",
            "--name",
            "hub",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"Open: https://{name}:8443\n", result.stdout)
        self.assertIn("\nHTTPS_PORT=8443\n", self.env_file.read_text())

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_refused_free_name_still_finishes_the_install(self):
        self.stub_broker(refuse=True)
        result = self.run_install(
            "install",
            "--core-only",
            "--name",
            "hub",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Open: http://", result.stdout)
        text = self.env_file.read_text()
        self.assertNotIn("dns_bawthub", text)
        self.assertNotIn("\nHTTPS_DOMAIN=i-", text)
        said = result.stdout
        self.assertIn('The address you asked for, "hub", was not set up.', said)
        self.assertIn("configure --retry-address", said)
        # First, before the address that does work.
        self.assertLess(said.index('"hub", was not'), said.index("Open: http://"))
        # Every later look says it again, first.
        env: dict[str, Any] = {"FAKE_FRONTEND": "running"}
        opened = self.run_install("open", **env).stdout
        self.assertLess(opened.index('"hub", was not'), opened.index("Open: http://"))
        facts = self.run_install("open", "--facts", **env).stdout
        self.assertIn('RETRY=Try the address "hub" again\n', facts)
        # The menu offers it; Enter tries the same name, and then it is over.
        self.stub_broker(friendly=True)
        status, output = self.run_terminal(
            [("Choose [1]:", "2"), ("Name [hub]:", "")],
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
            **env,
        )
        self.assertEqual(status, 0, output)
        self.assertIn('2) Try the address "hub" again', output)
        self.assertIn("Open: https://hub.names.example.test", output)
        self.assertNotIn("was not set up", output)
        facts = self.run_install("open", "--facts", **env).stdout
        self.assertIn("RETRY=\n", facts)

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_free_name_that_cannot_start_finishes_without_https(self):
        # A missing certificate and an HTTPS image that won't download both
        # fail only while HTTPS_DOMAIN is set.
        for flag in ("FAKE_NO_CERT", "FAKE_HTTPS_PULL_FAIL"):
            with self.subTest(flag):
                shutil.rmtree(self.dir, ignore_errors=True)
                (self.root / "home/bootstrap-calls").unlink(missing_ok=True)
                self.stub_broker(friendly=True)
                name = "hub.names.example.test"
                result = self.run_install(
                    "install",
                    "--core-only",
                    "--name",
                    "hub",
                    BAWTHUB_LAN_NAME_API="https://broker.example.test",
                    **{flag: "1"},
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.bootstrap_calls().count("up"), 2)
                self.assertIn("Open: http://", result.stdout)
                self.assertIn(
                    "certificate or HTTPS images did not arrive", result.stdout
                )
                env = self.env_file.read_text()
                self.assertIn("\nHTTPS_DOMAIN=\n", env)
                self.assertNotIn(f"HTTPS_DOMAIN={name}", env)
                self.assertNotIn("did not start with everything on", result.stdout)

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_free_name_and_optional_parts_fall_back_only_as_needed(self):
        self.stub_broker(friendly=True)
        name = "hub.names.example.test"
        # Voice alone fails: HTTPS stays, voice and agent tools go off.
        result = self.run_install(
            "install",
            "--name",
            "hub",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
            FAKE_OPTIONAL_FAIL="1",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        env = self.env_file.read_text()
        self.assertIn(f"\nHTTPS_DOMAIN={name}\n", env)
        self.assertIn("\nVOICE=off\n", env)
        self.assertNotIn("certificate or HTTPS images did not arrive", result.stdout)
        self.assertIn("so voice replies and agent tools are off for now", result.stdout)
        # Both fail: the install still starts with neither.
        shutil.rmtree(self.dir)
        (self.root / "home/bootstrap-calls").unlink()
        result = self.run_install(
            "install",
            "--name",
            "hub",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
            FAKE_OPTIONAL_FAIL="1",
            FAKE_NO_CERT="1",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.bootstrap_calls().count("up"), 4)
        env = self.env_file.read_text()
        self.assertIn("\nHTTPS_DOMAIN=\n", env)
        self.assertIn("\nVOICE=off\n", env)
        self.assertIn("certificate or HTTPS images did not arrive", result.stdout)
        self.assertIn("so voice replies and agent tools are off for now", result.stdout)

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_core_failure_keeps_the_free_name_for_the_rerun(self):
        self.stub_broker(friendly=True)
        name = "hub.names.example.test"
        result = self.run_install(
            "install",
            "--name",
            "hub",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
            FAKE_BOOTSTRAP_FAIL="1",
        )
        self.assertNotEqual(result.returncode, 0)
        env = self.env_file.read_text()
        self.assertIn(f"\nHTTPS_DOMAIN={name}\n", env)
        self.assertNotIn("\nVOICE=off\n", env)

    def test_explicit_managed_https_does_not_fall_back(self):
        self.stub_broker()
        result = self.run_install(
            "install",
            "--core-only",
            "--managed-https",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
            FAKE_NO_CERT="1",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("\nHTTPS_DOMAIN=i-", self.env_file.read_text())

    def test_same_managed_https_command_resumes_a_failed_first_install(self):
        self.stub_broker()
        broker = {"BAWTHUB_LAN_NAME_API": "https://broker.example.test"}
        failed = self.run_install(
            "install", "--managed-https", FAKE_NO_CERT="1", **broker
        )
        self.assertNotEqual(failed.returncode, 0)
        resumed = self.run_install("install", "--managed-https", **broker)
        self.assertNotIn("For an existing installation", resumed.stderr)
        self.assertEqual(resumed.returncode, 0, resumed.stderr)

    def test_free_name_is_skipped_on_request(self):
        self.stub_broker()
        result = self.run_install(
            "install",
            "--core-only",
            "--no-managed-https",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.broker_calls(), "")
        self.assertNotIn("dns_bawthub", self.env_file.read_text())
        self.assertNotIn("No free HTTPS name", result.stdout)
        # A rerun is a repair, never a second enrollment.
        result = self.run_install(
            "install", BAWTHUB_LAN_NAME_API="https://broker.example.test"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.broker_calls(), "")

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_unattended_first_install_claims_a_short_word_name(self):
        id_name = self.stub_broker(friendly=True)
        result = self.run_install(
            "install",
            "--core-only",
            "--managed-https",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        found = re.search(r"\nHTTPS_DOMAIN=(.*)\n", self.env_file.read_text())
        assert found is not None
        domain = found[1]
        # Two words and a number; never the login name without asking.
        self.assertRegex(domain, r"^[a-z]+-[a-z]+-[0-9]{2}\.names\.example\.test$")
        self.assertIn(f"Open: https://{domain}\n", result.stdout)
        self.assertIn("Bookmark it", result.stdout)
        identity = (self.dir / "deploy/.lan-name").read_text().splitlines()
        self.assertEqual(identity[2:], [domain, id_name])
        self.assertIn("/v1/names/", self.broker_calls())

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_install_with_a_name_then_rename_with_configure(self):
        self.stub_broker(friendly=True)
        result = self.run_install(
            "install",
            "--core-only",
            "--name",
            "Hub",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Open: https://hub.names.example.test\n", result.stdout)
        result = self.run_install(
            "configure",
            "--name",
            "den",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(
            "\nHTTPS_DOMAIN=den.names.example.test\n", self.env_file.read_text()
        )
        identity = (self.dir / "deploy/.lan-name").read_text().splitlines()
        self.assertEqual(
            identity[2:], ["den.names.example.test", "hub.names.example.test"]
        )
        for bad in ("ab", "-hub", "i-hub", "a--b"):
            with self.subTest(bad):
                result = self.run_install("configure", "--name", bad)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("3 to 30", result.stderr)
        result = self.run_install("install", "--name", "hub", "--no-managed-https")
        self.assertNotEqual(result.returncode, 0)

    def last_address_call(self) -> str:
        return re.findall(
            r"--request (PUT|DELETE) .*/address$", self.broker_calls(), re.M
        )[-1]

    def hide_calls(self) -> int:
        return len(
            re.findall(r"--request DELETE \S+/address$", self.broker_calls(), re.M)
        )

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_turning_the_free_name_off_takes_it_out_of_dns_and_on_brings_it_back(self):
        self.stub_broker(friendly=True)
        api = {"BAWTHUB_LAN_NAME_API": "https://broker.example.test"}
        result = self.run_install("install", "--core-only", "--name", "hub", **api)
        self.assertEqual(result.returncode, 0, result.stderr)
        identity = self.dir / "deploy/.lan-name"
        marker = self.dir / "deploy/.lan-name.off"
        saved = identity.read_text()
        self.assertEqual(self.hide_calls(), 0)

        result = self.run_install("configure", "--https-domain", "off")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.hide_calls(), 1)
        self.assertIn("hub.names.example.test is off", result.stderr)
        self.assertNotIn(saved.splitlines()[1], self.broker_calls())
        self.assertEqual(identity.read_text(), saved)
        # The refresher, one already running included, stops before the call.
        self.assertIn(
            "stop com.bawthub.lan-name.sample.service",
            (self.root / "home/lan-timer-calls").read_text(),
        )
        # Once is enough: later changes don't contact the service.
        result = self.run_install("configure", "--port", "3111")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.hide_calls(), 1)

        result = self.run_install("configure", "--managed-https", **api)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Open: https://hub.names.example.test", result.stdout)
        self.assertEqual(self.last_address_call(), "PUT")
        self.assertFalse(marker.exists())

        # Your own domain replaces it, so the free one comes down too.
        result = self.run_install(
            "configure",
            "--https-domain",
            "hub.example.test",
            "--https-dns",
            "cloudflare",
            "--https-credentials",
            str(self.https_credentials("CF_Token=cf-sample\n")),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.hide_calls(), 2)
        self.assertIn("\nHTTPS_DOMAIN=hub.example.test\n", self.env_file.read_text())

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_a_refresh_under_way_when_the_name_goes_off_does_not_leave_it_published(
        self,
    ):
        name = self.stub_broker()
        result = self.run_install(
            "install",
            "--core-only",
            "--managed-https",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        identity = self.dir / "deploy/.lan-name"
        marker = self.dir / "deploy/.lan-name.off"

        def refresh():
            done = subprocess.run(
                [
                    BASH,
                    str(self.dir / "deploy/compose/https/managed-name.sh"),
                    str(identity),
                    "",
                    str(self.env_file),
                ],
                env=self.install_env(),
                capture_output=True,
                text=True,
                timeout=20,
            )
            self.assertEqual(done.returncode, 0, done.stderr)

        # The installer turns the name off while the refresh is sending.
        stub = self.broker_curl(name)
        self._exe(
            self.bin / "curl",
            stub.replace(
                "#!/bin/sh\n",
                f'#!/bin/sh\ncase " $* " in *" PUT "*) : > "{marker}" ;; esac\n',
                1,
            ),
        )
        refresh()
        self.assertEqual(self.last_address_call(), "DELETE")
        self.assertTrue(marker.exists())
        # Off, a leftover refresh says nothing to the service.
        before = self.broker_calls()
        refresh()
        self.assertEqual(self.broker_calls(), before)

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_uninstall_keeping_data_takes_the_free_name_out_of_dns_until_install(self):
        self.stub_broker(friendly=True)
        api = {"BAWTHUB_LAN_NAME_API": "https://broker.example.test"}
        result = self.run_install("install", "--core-only", "--name", "hub", **api)
        self.assertEqual(result.returncode, 0, result.stderr)
        result = self.run_install("uninstall")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.hide_calls(), 1)
        self.assertTrue((self.dir / "deploy/.lan-name.off").exists())
        result = self.run_install("install", **api)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.last_address_call(), "PUT")
        self.assertFalse((self.dir / "deploy/.lan-name.off").exists())
        self.assertIn("Open: https://hub.names.example.test", result.stdout)

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_free_name_that_could_not_be_taken_down_is_said_and_tried_again(self):
        self.stub_broker(friendly=True)
        result = self.run_install(
            "install",
            "--core-only",
            "--name",
            "hub",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.stub_broker(refuse=True)
        off = ("configure", "--https-domain", "off")
        result = self.run_install(*off)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Could not take hub.names.example.test", result.stderr)
        self.assertIn(
            f'bash "{self.dir}/deploy/install.sh" configure --https-domain off',
            result.stderr,
        )
        # Not confirmed (an interrupted run leaves the same), so any later run
        # tries again; once confirmed, only turning it off again does.
        marker = self.dir / "deploy/.lan-name.off"
        self.assertEqual(marker.read_text(), "")
        self.stub_broker(friendly=True)
        for args, calls in (
            (("configure", "--port", "3111"), 2),
            (("configure", "--port", "3112"), 2),
            (off, 3),
        ):
            result = self.run_install(*args)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(self.hide_calls(), calls, args)
        self.assertEqual(marker.read_text(), "done\n")

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_an_install_that_never_got_a_free_name_is_not_told_it_had_one(self):
        self.stub_broker(friendly=True)
        api = {"BAWTHUB_LAN_NAME_API": "https://broker.example.test"}
        result = self.run_install("install", "--core-only", "--name", "hub", **api)
        self.assertEqual(result.returncode, 0, result.stderr)
        identity = self.dir / "deploy/.lan-name"
        marker = self.dir / "deploy/.lan-name.off"
        # What enrolling leaves when the service never answered.
        identity.write_text("".join(identity.read_text().splitlines(True)[:2]))
        off = ("configure", "--https-domain", "off")
        self.stub_broker(refuse=True)
        result = self.run_install(*off)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(
            "Could not check that this computer's network address is out of public DNS",
            result.stderr,
        )
        self.assertNotIn("Could not take", result.stderr)
        self.stub_broker(friendly=True)
        result = self.run_install(*off)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("public DNS", result.stderr)
        self.assertEqual(marker.read_text(), "done\n")

    def test_free_name_flags_conflict_and_opt_out_is_install_only(self):
        result = self.run_install(
            "install", "--core-only", "--managed-https", "--no-managed-https"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not both", result.stderr)
        result = self.run_install("configure", "--no-managed-https")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("only for install", result.stderr)

    def test_managed_https_never_enrolls_when_its_port_conflicts(self):
        result = self.run_install(
            "install", "--core-only", "--managed-https", "--https-port", "3000"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("both the HTTPS port and FRONTEND_PORT", result.stderr)
        self.assertFalse(self.env_file.exists())
        self.assertFalse((self.dir / "deploy/.lan-name").exists())

    def test_install_requires_a_working_host_python_before_checkout(self):
        self._exe(self.bin / "python3", "#!/bin/sh\nexit 127\n")
        result = self.run_install("install", "--core-only")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Install Python 3.9 or newer", result.stderr)
        self.assertFalse(self.dir.exists())
        self.assertFalse((self.root / "bootstrap-calls").exists())

    def test_installer_and_bootstrap_reject_host_python_38(self):
        # Exercise the actual inline preflight with the older version tuple,
        # without requiring an end-of-life Python in the test environment.
        self._exe(
            self.bin / "python3",
            f"#!{sys.executable}\n"
            "import sys\n"
            "sys.version_info = (3, 8, 20)\n"
            "exec(sys.argv[3])\n",
        )
        result = self.run_install("install", "--core-only")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Install Python 3.9 or newer", result.stderr)
        self.assertFalse(self.dir.exists())

        for action in ("up", "update", "houses"):
            with self.subTest(action=action):
                result = subprocess.run(
                    [BASH, str(DEPLOY / "bootstrap.sh"), action],
                    env=self.install_env(TENANT_ENV=str(self.root / "missing.env")),
                    capture_output=True,
                    text=True,
                    timeout=60,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Install Python 3.9 or newer", result.stderr)

    def run_terminal(
        self,
        answers: list[tuple[str, str]],
        *,
        piped: bool = False,
        script: Path | None = None,
        args: tuple[str, ...] = (),
        **extra: str,
    ):
        """Real controlling TTY, even when the launcher's stdin is a pipe."""
        path = str(script or self.src / "deploy/install.sh")
        command = [BASH, path, *args]
        if piped:
            pipe = 'path=$1; shell=$2; shift 2; cat "$path" | "$shell" -s -- "$@"'
            command = [BASH, "-c", pipe, "sh", path, BASH, *args]
        # Not pty.fork(): parallel test workers have threads, and Python code run
        # between fork and exec can deadlock. This small launcher takes the
        # terminal as its controlling one, then becomes the command.
        launcher = (
            "import fcntl, os, sys, termios; "
            "fcntl.ioctl(0, termios.TIOCSCTTY, 0); "
            "os.execvp(sys.argv[1], sys.argv[1:])"
        )
        fd, terminal = pty.openpty()
        process = subprocess.Popen(
            [sys.executable, "-c", launcher, *command],
            env=self.install_env(**extra),
            stdin=terminal,
            stdout=terminal,
            stderr=terminal,
            start_new_session=True,
        )
        os.close(terminal)
        output = bytearray()
        pending = list(answers)
        deadline = time.monotonic() + 20
        try:
            while time.monotonic() < deadline:
                ready, _, _ = select.select([fd], [], [], 0.1)
                if ready:
                    try:
                        chunk = os.read(fd, 65536)
                    except OSError:
                        break
                    if not chunk:
                        break
                    output.extend(chunk)
                if pending and pending[0][0].encode() in output:
                    _, answer = pending.pop(0)
                    os.write(fd, (answer + "\n").encode())
            else:
                process.kill()
                self.fail(f"PTY timeout: {output.decode(errors='replace')}")
        finally:
            os.close(fd)
            status = process.wait()
        self.assertFalse(pending, output.decode(errors="replace"))
        return status, output.decode(errors="replace")

    def bootstrap_calls(self):
        calls = self.root / "home/bootstrap-calls"
        return calls.read_text().splitlines() if calls.exists() else []

    def test_first_run_copies_current_template_and_leaves_password_to_bootstrap(self):
        result = self.run_install()
        self.assertEqual(result.returncode, 0, result.stderr)
        example = (self.src / "deploy/tenant.env.example").read_text()
        self.assertEqual(self.env_file.read_text(), example)
        self.assertEqual(stat.S_IMODE(self.env_file.stat().st_mode), 0o600)
        self.assertNotIn(
            "\nLLM_BAWT_POSTGRES_PASSWORD=", "\n" + self.env_file.read_text()
        )
        self.assertEqual(self.bootstrap_calls(), ["up"])
        self.assertIn("http://localhost:3000/setup", result.stdout)

    def test_occupied_defaults_refuse_then_first_install_uses_selected_ports(self):
        protected = self.root / "protected"
        protected.mkdir()
        baseline = {
            "container": b"id-image-startedAt",
            "volume": b"tenant data",
            "secret": b"secret bytes",
        }
        for name, content in baseline.items():
            (protected / name).write_bytes(content)
        ports = (
            "[::]:3000->3000/tcp, 127.0.0.1:8642->8642/tcp, 127.0.0.1:8001->8001/tcp"
        )
        options = {
            "--port": (3000, "13000"),
            "--service-port": (8642, "18642"),
            "--mcp-port": (8001, "18001"),
        }
        args = ("install", "--core-only", "--tenant-name", "second")
        for omitted, (default, _) in options.items():
            others = [
                arg
                for flag, (_, port) in options.items()
                if flag != omitted
                for arg in (flag, port)
            ]
            result = self.run_install(*args, *others, FAKE_PUBLISHED_PORTS=ports)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(
                f"Port {default} is already in use. Choose a free port with {omitted}.",
                result.stderr,
            )
            self.assertFalse(self.env_file.exists())
            self.assertEqual(self.bootstrap_calls(), [])
        all_ports = [arg for flag, (_, port) in options.items() for arg in (flag, port)]
        result = self.run_install(
            *args, *all_ports, "--microphone", "off", FAKE_PUBLISHED_PORTS=ports
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        saved = self.env_file.read_bytes()
        settings = self.manifest_settings()
        self.assertEqual(settings["TENANT_NAME"], "second")
        self.assertEqual(
            [settings[k] for k in ("FRONTEND_PORT", "SERVICE_PORT", "MCP_PORT")],
            ["13000", "18642", "18001"],
        )
        self.assertEqual(self.bootstrap_calls(), ["up"])
        self.assertIn("http://localhost:13000/setup", result.stdout)
        result = self.run_install("install", "--tenant-name", "third")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.env_file.read_bytes(), saved)
        self.assertEqual(self.bootstrap_calls(), ["up"])
        result = self.run_install(
            "install", FAKE_PUBLISHED_PORTS=ports + ", [::]:13000->3000/tcp"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.env_file.read_bytes(), saved)
        self.assertEqual(self.bootstrap_calls(), ["up", "up"])
        self.assertEqual(
            {p.name: p.read_bytes() for p in protected.iterdir()}, baseline
        )
        calls = (self.root / "home/docker-calls").read_text().splitlines()
        self.assertTrue(
            all(
                line.startswith(
                    (
                        "info",
                        "compose version",
                        "context inspect",
                        "ps ",
                        "network ls ",
                        "volume ls ",
                    )
                )
                for line in calls
            ),
            calls,
        )

    @unittest.skipUnless(sys.platform.startswith("linux"), "reads /proc/net")
    def test_fresh_install_checks_a_real_host_listener(self):
        # The production default reads the host's real tables. --port is checked
        # first, so the port this test binds decides the result, not other host
        # listeners (a live app on 8642, say).
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            port = listener.getsockname()[1]
            result = self.run_install(
                "install", "--port", str(port), BAWTHUB_PROC_NET=""
            )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            f"Port {port} is already in use. Choose a free port with --port.",
            result.stderr,
        )
        self.assertFalse(self.env_file.exists())
        self.assertEqual(self.bootstrap_calls(), [])

    def test_linux_port_check_uses_listening_sockets_only(self):
        # 0A is LISTEN; 01 (ESTABLISHED) on the frontend port must not block.
        self.write_listeners("tcp", (3000, "01"))
        self.write_listeners("tcp6", (8642, "0A"))
        result = self.run_install("install")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "Port 8642 is already in use. Choose a free port with --service-port.",
            result.stderr,
        )
        self.assertNotIn("Port 3000", result.stderr)
        self.assertFalse(self.env_file.exists())
        self.assertEqual(self.bootstrap_calls(), [])
        result = self.run_install("install", "--service-port", "18642")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.manifest_settings()["SERVICE_PORT"], "18642")

    def test_fresh_install_checks_coding_preview_ports(self):
        ports = "[::]:3102->3000/tcp"
        result = self.run_install("install", FAKE_PUBLISHED_PORTS=ports)
        self.assertIn(
            "Port 3102 is already in use. Choose a free port with --preview-port.",
            result.stderr,
        )
        self.assertFalse(self.env_file.exists())
        result = self.run_install(
            "install", "--preview-port", "13101", FAKE_PUBLISHED_PORTS=ports
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.manifest_settings()["HOUSE_PREVIEW_PORT_BASE"], "13101")
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_darwin_port_check_uses_local_listener_not_peer_port(self):
        self._exe(
            self.bin / "uname",
            '#!/bin/sh\ncase "$1" in -s) echo Darwin;; *) echo arm64;; esac\n',
        )
        self._exe(
            self.bin / "netstat",
            "#!/bin/sh\nprintf '%s\\n' 'tcp46 0 0 *.8001 *.* LISTEN' "
            "'tcp4 0 0 127.0.0.1.41255 127.0.0.1.3000 ESTABLISHED'\n",
        )
        result = self.run_install("install")
        self.assertIn(
            "Port 8001 is already in use. Choose a free port with --mcp-port.",
            result.stderr,
        )
        self.assertFalse(self.env_file.exists())
        self.assertEqual(self.bootstrap_calls(), [])

    def test_a_mac_is_kept_awake_for_as_long_as_the_installer_runs(self):
        calls = self.root / "home/caffeinate-calls"
        self._exe(
            self.bin / "caffeinate",
            '#!/bin/sh\necho "$*" >> "$HOME/caffeinate-calls"\n',
        )
        self._exe(
            self.bin / "pmset",
            "#!/bin/sh\necho \"Now drawing from '${FAKE_POWER:-AC Power}'\"\n",
        )
        self.run_install("install")
        self.assertFalse(calls.exists(), "only a Mac has caffeinate")

        self._exe(
            self.bin / "uname",
            '#!/bin/sh\ncase "$1" in -s) echo Darwin;; *) echo arm64;; esac\n',
        )
        result = self.run_install("update")
        self.assertIn("Keeping this Mac awake", result.stderr)
        result = self.run_install("update", FAKE_POWER="Battery Power")
        self.assertIn("on battery", result.stderr)
        self.assertNotIn("Keeping this Mac awake", result.stderr)
        deadline = time.monotonic() + 5  # it runs beside the installer
        while not calls.exists() or calls.read_text().count("\n") < 2:
            self.assertLess(time.monotonic(), deadline, "caffeinate never ran")
            time.sleep(0.05)
        self.assertRegex(calls.read_text(), r"\A(-s -i -w [0-9]+\n){2}\Z")

        # The release's own installer runs under the first one's hold.
        calls.unlink()
        self.run_install("update", BAWTHUB_AWAKE="1")
        self.run_install("uninstall")
        self.assertFalse(calls.exists())

    def test_help_after_an_action_shows_help_and_changes_nothing(self):
        for action in ("install", "update", "configure", "uninstall"):
            for flag in ("--help", "-h"):
                result = self.run_install(action, flag)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("Usage: install.sh", result.stdout)
        self.assertFalse(self.dir.exists())
        self.assertEqual(self.bootstrap_calls(), [])

    def test_fresh_install_refuses_existing_project_and_secrets_even_with_free_ports(
        self,
    ):
        for command in ("ps --all", "volume ls", "network ls"):
            quiet = " --quiet --filter label=com.docker.compose.project=sample"
            result = self.run_install("install", FAKE_OCCUPIED_RESOURCE=command + quiet)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Docker project sample already exists", result.stderr)
            self.assertFalse(self.env_file.exists())
        result = self.run_install("install", FAKE_CONTAINER_INVENTORY="sample-app|||")
        self.assertIn("Container sample-app already exists", result.stderr)
        result = self.run_install("install", FAKE_VOLUME_INVENTORY="sample_pg-data")
        self.assertIn("Volume sample_pg-data already exists", result.stderr)
        secrets = self.root / "home/.config/bawthub/sample"
        secrets.mkdir(parents=True)
        key = secrets / ".llm-bawt-secret-key"
        key.write_bytes(b"existing key")
        result = self.run_install("install")
        self.assertIn("already has a secrets directory", result.stderr)
        self.assertEqual(key.read_bytes(), b"existing key")
        self.assertFalse(self.env_file.exists())
        self.assertEqual(self.bootstrap_calls(), [])

    def test_fresh_install_validates_all_options_before_bootstrap(self):
        for args in (
            ("--tenant-name", "Bad-name"),
            ("--service-port", "0"),
            ("--mcp-port", "99999"),
        ):
            result = self.run_install("install", *args)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Unsupported setting", result.stderr)
            self.assertFalse(self.dir.exists())
        result = self.run_install(
            "install", "--port", "01300", "--service-port", "1300"
        )
        self.assertIn("Port 1300 is selected twice", result.stderr)
        self.assertFalse(self.env_file.exists())
        self.assertEqual(self.bootstrap_calls(), [])

    def test_rerun_after_interrupted_install_keeps_manifest_and_finishes(self):
        # The old installer died after writing an unmodified template copy.
        self.assertEqual(self.run_install().returncode, 0)
        first = self.env_file.read_text()
        result = self.run_install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("keeping existing", result.stderr)
        self.assertEqual(self.env_file.read_text(), first)
        self.assertEqual(self.bootstrap_calls(), ["up", "up"])

    def test_same_first_install_command_resumes_after_a_failed_start(self):
        failed = self.run_install("install", "--core-only", FAKE_BOOTSTRAP_FAIL="1")
        self.assertNotEqual(failed.returncode, 0)
        deploy = self.env_file.parent
        pending = deploy / ".first-install-pending"
        self.assertTrue(pending.is_file())
        # bootstrap wrote secrets before the start failed
        (deploy / ".master-key").write_text("leftover\n")
        resumed = self.run_install("install", "--core-only")
        self.assertEqual(resumed.returncode, 0, resumed.stderr)
        self.assertFalse(pending.exists())
        self.assertEqual((deploy / ".master-key").read_text(), "leftover\n")
        # once finished, first-install flags are refused again
        again = self.run_install("install", "--core-only")
        self.assertNotEqual(again.returncode, 0)

    def test_rerun_preserves_an_explicit_existing_database_password(self):
        self.assertEqual(self.run_install().returncode, 0)
        manifest = self.env_file.read_text().replace(
            "#LLM_BAWT_POSTGRES_PASSWORD=<only-for-an-existing-database>",
            "LLM_BAWT_POSTGRES_PASSWORD=existing-db-secret",
        )
        self.assertIn("\nLLM_BAWT_POSTGRES_PASSWORD=existing-db-secret\n", manifest)
        self.env_file.write_text(manifest)
        result = self.run_install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.env_file.read_text(), manifest)

    def test_gh_token_config_keeps_caller_plugin_dirs_as_valid_json(self):
        # Docker Desktop loads compose through the caller's config dir; the
        # temporary GH_TOKEN config must keep that dir, even with odd names.
        plugin_dir = '/Users/a b/Docker"Pro\\files/cli-plugins'
        captured = self.root / "temp-config.json"
        self._exe(
            self.bin / "docker",
            "#!/bin/sh\n"
            'case "$*" in\n'
            "  'info --format'*) printf '%s\\n' \"$FAKE_PLUGIN\" ;;\n"
            '  "compose version") cp "$DOCKER_CONFIG/config.json" "$CAPTURE" ;;\n'
            "esac\nexit 0\n",
        )
        result = self.run_install(
            GH_TOKEN="test-token",
            FAKE_PLUGIN=f"{plugin_dir}/docker-compose",
            CAPTURE=str(captured),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        config = json.loads(captured.read_text())
        self.assertEqual(config["cliPluginsExtraDirs"], [plugin_dir])
        self.assertIn("ghcr.io", config["auths"])

    def test_quiet_progress_and_private_log(self):
        result = self.run_install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Preparing BawtHub", result.stderr)
        self.assertNotIn('"internal"', result.stdout + result.stderr)
        logs = list((self.root / "home/.local/state/bawthub").glob("*.log"))
        self.assertEqual(len(logs), 1)
        self.assertIn('"internal"', logs[0].read_text())
        self.assertEqual(stat.S_IMODE(logs[0].stat().st_mode), 0o600)

    def test_update_stops_untouched_when_the_sign_in_proxy_has_no_secret(self):
        self.assertEqual(self.run_install().returncode, 0)
        source = self.dir / "deploy/bootstrap.sh"
        with self.env_file.open("a") as manifest:
            manifest.write("BAWTHUB_IDENTITY_HEADERS=trusted\n")
        before = (
            self.env_file.read_text(),
            source.read_bytes(),
            self.bootstrap_calls(),
        )
        refused = self.run_install("update")
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("X-BawtHub-Proxy-Secret", refused.stderr)
        self.assertIn("Nothing was changed", refused.stderr)
        self.assertEqual(
            (self.env_file.read_text(), source.read_bytes(), self.bootstrap_calls()),
            before,
        )
        with self.env_file.open("a") as manifest:
            manifest.write(f"BAWTHUB_IDENTITY_PROXY_SECRET={'s' * 32}\n")
        accepted = self.run_install("update")
        self.assertEqual(accepted.returncode, 0, accepted.stderr)

    def test_actionable_failure_and_safe_rerun(self):
        failed = self.run_install(FAKE_BOOTSTRAP_FAIL="1")
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("Database could not start: disk is full", failed.stderr)
        self.assertIn("run the same command again", failed.stderr)
        before = self.env_file.read_text()
        resumed = self.run_install()
        self.assertEqual(resumed.returncode, 0, resumed.stderr)
        self.assertEqual(self.env_file.read_text(), before)

    def test_a_failed_part_is_named_with_its_own_next_step(self):
        stop = self.root / "stopped"
        failed = self.run_install(FAKE_PART_FAIL="1", BAWTHUB_STOP_FILE=str(stop))
        self.assertEqual(failed.returncode, 1)
        # install.ps1's window gets all of it: the part, its reason, the next step.
        self.assertIn("ops-reconciler) did not start: mixed versions", stop.read_text())
        self.assertIn("Running this again won't help.", stop.read_text())
        _, _, end = failed.stderr.partition("Could not finish: ")
        self.assertIn("ops-reconciler) did not start: mixed versions", end)
        self.assertIn("Running this again won't help.", end)
        self.assertIn("Details: ", end)
        self.assertNotIn("run the same command again", end)
        self.assertNotIn("normal log line", failed.stderr)
        log = Path(end.split("Details: ")[1].splitlines()[0]).read_text()
        self.assertIn("normal log line", log)
        self.assertIn("mixed versions", log)

    def test_bootstraps_own_reason_replaces_the_log_lines(self):
        failed = self.run_install(FAKE_BOOTSTRAP_DIE="1")
        self.assertEqual(failed.returncode, 1)
        _, _, end = failed.stderr.partition("Could not finish: ")
        self.assertIn("  port 3000 is taken\nFix the issue above", end)
        self.assertNotIn("normal log line", failed.stderr)

    def test_an_update_that_went_back_says_which_part_failed(self):
        self.existing_install()
        self.publish_release("d")
        stop = self.root / "stopped"
        result = self.run_install(
            "update", FAKE_PART_FAIL="1", BAWTHUB_STOP_FILE=str(stop)
        )
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("your previous version is running.", stop.read_text())
        self.assertIn("mixed versions", stop.read_text())
        _, _, end = result.stderr.partition("your previous version is running.")
        self.assertIn("ops-reconciler) did not start: mixed versions", end)
        self.assertIn("Running this again won't help.", end)

    def test_first_install_finishes_without_failing_optional_parts(self):
        result = self.run_install(FAKE_OPTIONAL_FAIL="1", FAKE_SETUP="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.bootstrap_calls().count("up"), 2)
        env = self.env_file.read_text()
        self.assertIn("\nVOICE=off\n", env)
        self.assertIn("\nAGENT_TOOLS=0\n", env)
        out = result.stdout + result.stderr
        self.assertIn("trying again with chat and bots only", out)
        self.assertIn("so voice replies and agent tools are off for now", out)
        self.assertIn("Change settings", out)

    def test_a_passing_core_failure_keeps_every_setting(self):
        self.fake_gpu(30000)
        result = self.run_install(
            FAKE_CORE_FAIL="1",
            FAKE_MEMORY=str(16 * 1024**3),
            FAKE_CDI_DEVICES="nvidia.com/gpu=all",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.bootstrap_calls().count("up"), 2)
        env = self.env_file.read_text()
        self.assertIn("\nVOICE=pocket\n", env)
        self.assertIn("\nGPU=1\n", env)
        self.assertNotIn("\nAGENT_TOOLS=0\n", env)
        out = result.stdout + result.stderr
        self.assertIn("trying again with the same settings", out)
        self.assertNotIn("for now", out)

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_a_passing_core_failure_keeps_the_free_https_name(self):
        self.stub_broker(friendly=True)
        name = "hub.names.example.test"
        result = self.run_install(
            "install",
            "--name",
            "hub",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
            FAKE_CORE_FAIL="1",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.bootstrap_calls().count("up"), 2)
        self.assertIn(f"\nHTTPS_DOMAIN={name}\n", self.env_file.read_text())

    def test_a_core_that_keeps_failing_is_retried_once_then_falls_back(self):
        result = self.run_install(FAKE_CORE_FAIL="2")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.bootstrap_calls().count("up"), 3)
        self.assertIn("\nVOICE=off\n", self.env_file.read_text())
        self.assertIn("BawtHub did not start with everything on", result.stdout)

    def test_a_main_part_that_downloads_on_the_second_try_keeps_every_setting(self):
        result = self.run_install(FAKE_CORE_DOWNLOAD="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.bootstrap_calls().count("up"), 2)
        env = self.env_file.read_text()
        self.assertIn("\nVOICE=pocket\n", env)
        self.assertNotIn("\nAGENT_TOOLS=0\n", env)
        out = result.stdout + result.stderr
        self.assertIn("did not download; trying again with the same settings", out)
        self.assertNotIn("for now", out)

    def test_a_main_part_that_never_downloads_stops_with_the_reason(self):
        result = self.run_install(FAKE_CORE_DOWNLOAD="99")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(self.bootstrap_calls().count("up"), 2)
        _, _, end = result.stderr.partition("Could not finish: ")
        self.assertIn("(app) could not be downloaded: not found", end)
        self.assertIn("Check your internet connection", end)
        self.assertNotIn("chat and bots only", result.stderr)
        # Nothing was switched off, so the rerun has everything on.
        rerun = self.run_install()
        self.assertEqual(rerun.returncode, 0, rerun.stderr)
        env = self.env_file.read_text()
        self.assertIn("\nVOICE=pocket\n", env)
        self.assertNotIn("\nAGENT_TOOLS=0\n", env)

    def add_bh_stub(self) -> None:
        self._exe(
            self.src / "deploy/bh",
            '#!/usr/bin/env bash\necho "bh-stub dir=$BAWTHUB_DIR env=${TENANT_ENV:-} args=$*"\n',
        )
        self.commit_src("bh")

    def cli_only_fixture(self) -> tuple[str, str]:
        """The real bh and a stub BawtHub API that admits one connection token."""
        import http.server
        import threading

        for name in ("bh", "bh-chat.cjs", "bh-render.cjs", "bh-turn-status.cjs"):
            shutil.copy(DEPLOY / name, self.src / "deploy" / name)
        self.commit_src("bh")
        token = "bhpat_" + "s" * 43

        class Api(http.server.BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:
                pass

            def reply(
                self, status: int, body: str, kind: str = "application/json"
            ) -> None:
                self.send_response(status)
                self.send_header("Content-Type", kind)
                self.end_headers()
                self.wfile.write(body.encode())

            def handle_one(self) -> None:
                ok = self.headers.get("Authorization") == f"Bearer {token}"
                if self.path.startswith("/api/chat/auth"):
                    return self.reply(
                        200,
                        json.dumps(
                            {
                                "entity_id": "sample-user" if ok else None,
                                "sign_in": "user" if ok else "none",
                            }
                        ),
                    )
                if not ok:
                    return self.reply(401, "{}")
                if self.path.startswith("/api/llm/chat/completions"):
                    body = json.loads(
                        self.rfile.read(int(self.headers["Content-Length"]))
                    )
                    chunk = {
                        "choices": [
                            {
                                "delta": {
                                    "content": f"heard {body['messages'][0]['content']} from {body.get('user')}"
                                }
                            }
                        ]
                    }
                    return self.reply(
                        200,
                        f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n",
                        "text/event-stream",
                    )
                return self.reply(404, "{}")

            do_GET = do_POST = handle_one

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Api)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}", token

    @unittest.skipUnless(shutil.which("node"), "bh needs Node.js")
    def test_cli_only_install_connects_bh_to_another_bawthub_without_docker(self):
        url, token = self.cli_only_fixture()
        home = self.root / "home"
        result = self.run_install(
            "install",
            "--cli-only",
            BAWTHUB_URL=url,
            BAWTHUB_TOKEN=token,
            BAWTHUB_NONINTERACTIVE="1",
            SHELL="/bin/bash",
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(
            (home / "docker-calls").exists(), "a CLI-only install never runs Docker"
        )
        self.assertFalse(self.env_file.exists())
        remote = home / ".config/bawthub/cli.env"
        self.assertEqual(stat.S_IMODE(remote.stat().st_mode), 0o600)
        self.assertIn(f"BAWTHUB_URL={url}\n", remote.read_text())
        self.assertNotIn(token, result.stdout + result.stderr)
        # The token lives outside the checkout, so git can never stage it.
        staged = subprocess.run(
            ["git", "-C", str(self.dir), "add", "-n", "-A"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        self.assertEqual(staged, "")
        launcher = home / ".local/bin/bh"
        env = {"PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}", "HOME": str(home)}

        def bh(*args: str, **extra: str):
            return subprocess.run(
                [str(launcher), *args],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                env={**env, **extra},
                timeout=30,
            )

        self.assertEqual(
            bh("status").stdout,
            f"Connected to {url} as sample-user (CLI-only install).\n",
        )
        ran = bh("chat", "-b", "sample-bot", "hello")
        self.assertEqual(
            (ran.returncode, ran.stdout),
            (0, "heard hello from sample-user\n"),
            ran.stderr,
        )
        # A -c command never inherits the saved token.
        ran = bh("chat", "-b", "sample-bot", "-c", "env")
        self.assertNotIn(token, ran.stdout + ran.stderr)
        # The saved token only goes to the saved address.
        ran = bh("status", BAWTHUB_URL="http://127.0.0.1:9")
        self.assertEqual(ran.returncode, 1)
        self.assertIn("differs from the saved BawtHub", ran.stderr)
        ran = bh("logs")
        self.assertEqual(ran.returncode, 1)
        self.assertIn("CLI-only install", ran.stderr)
        self.assertIn("run it on the machine that hosts BawtHub", ran.stderr)
        # bh api runs in the host's agent bridge, so not from a CLI-only install.
        ran = bh("api", "endpoints", "task")
        self.assertEqual(ran.returncode, 1)
        self.assertIn("run it on the machine that hosts BawtHub", ran.stderr)
        ran = bh("chat", "hi", BAWTHUB_TOKEN="bhpat_" + "x" * 43)
        self.assertEqual(ran.returncode, 1)
        self.assertIn("refused the connection token", ran.stderr)
        self.assertFalse((home / "docker-calls").exists())
        ran = bh("uninstall", BAWTHUB_NONINTERACTIVE="1")
        self.assertEqual(ran.returncode, 0, ran.stderr)
        self.assertFalse(self.dir.exists())
        self.assertFalse(launcher.exists())

    @unittest.skipUnless(shutil.which("node"), "bh needs Node.js")
    def test_cli_only_menu_choice_asks_for_the_address_and_a_hidden_token(self):
        url, token = self.cli_only_fixture()
        status, output = self.run_terminal(
            [
                ("Choose [1]:", "5"),
                ("BawtHub address", url),
                ("Paste the token", token),
            ],
            SHELL="/bin/bash",
        )
        self.assertEqual(status, 0, output)
        self.assertIn("5) Only the bh command", output)
        self.assertIn(f"The bh command is installed for {url}.", output)
        self.assertNotIn(token, output)
        self.assertTrue((self.root / "home/.config/bawthub/cli.env").exists())
        self.assertFalse(self.env_file.exists())
        self.assertFalse((self.root / "home/docker-calls").exists())

    @unittest.skipUnless(shutil.which("node"), "bh needs Node.js")
    def test_cli_only_uninstall_keeps_a_folder_it_did_not_create(self):
        url, token = self.cli_only_fixture()
        subprocess.run(["git", "clone", "-q", str(self.src), str(self.dir)], check=True)
        (self.dir / "my-notes.txt").write_text("prior work\n")
        env = dict(
            BAWTHUB_URL=url,
            BAWTHUB_TOKEN=token,
            BAWTHUB_NONINTERACTIVE="1",
            SHELL="/bin/bash",
        )
        result = self.run_install("install", "--cli-only", **env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        result = self.run_install("uninstall", "--cli-only", BAWTHUB_NONINTERACTIVE="1")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.dir / "my-notes.txt").read_text(), "prior work\n")
        self.assertIn("kept", result.stderr)
        self.assertFalse((self.root / "home/.local/bin/bh").exists())
        self.assertFalse((self.root / "home/.config/bawthub/cli.env").exists())
        # A folder the installer created but someone added work to is kept too.
        shutil.rmtree(self.dir)
        self.assertEqual(self.run_install("install", "--cli-only", **env).returncode, 0)
        (self.dir / "wip.txt").write_text("x\n")
        self.assertEqual(
            self.run_install(
                "uninstall", "--cli-only", BAWTHUB_NONINTERACTIVE="1"
            ).returncode,
            0,
        )
        self.assertTrue((self.dir / "wip.txt").exists())

    def test_install_puts_bh_on_path_for_this_installation(self):
        self.add_bh_stub()
        home = self.root / "home"
        result = self.run_install("install", "--core-only", SHELL="/bin/zsh")
        self.assertEqual(result.returncode, 0, result.stderr)
        launcher = home / ".local/bin/bh"
        self.assertEqual(stat.S_IMODE(launcher.stat().st_mode), 0o755)
        ran = subprocess.run(
            [str(launcher), "status"],
            capture_output=True,
            text=True,
            env={"PATH": os.environ["PATH"], "HOME": str(home)},
        )
        self.assertEqual(ran.stdout, f"bh-stub dir={self.dir} env= args=status\n")
        # ~/.local/bin was not on PATH: the login profile gets it once.
        profile = (home / ".zprofile").read_text()
        self.assertIn('export PATH="$HOME/.local/bin:$PATH"', profile)
        self.assertIn("Terminal: bh status", result.stdout)
        self.assertIn("Open a new terminal to use bh", result.stdout)
        # An update rewrites the same launcher and adds no second PATH line.
        self.assertEqual(self.run_install("update", SHELL="/bin/zsh").returncode, 0)
        self.assertEqual((home / ".zprofile").read_text(), profile)
        self.assertIn(f"BAWTHUB_CLI_HOME='{self.dir}'", launcher.read_text())

    def test_bash_login_profile_and_alternate_manifest(self):
        self.add_bh_stub()
        home = self.root / "home"
        home.mkdir(exist_ok=True)
        (home / ".bash_login").write_text("# mine\n")
        result = self.run_install("install", "--core-only", SHELL="/bin/bash")
        self.assertEqual(result.returncode, 0, result.stderr)
        # bash -l reads the first of .bash_profile, .bash_login, .profile.
        self.assertIn(".local/bin", (home / ".bash_login").read_text())
        self.assertFalse((home / ".profile").exists())
        alt = self.dir / "deploy/alt.env"
        alt.write_text(self.env_file.read_text())
        result = self.run_install("update", SHELL="/bin/bash", TENANT_ENV=str(alt))
        self.assertEqual(result.returncode, 0, result.stderr)
        launcher = home / ".local/bin/bh"
        env = {"PATH": os.environ["PATH"], "HOME": str(home)}
        ran = subprocess.run([str(launcher)], capture_output=True, text=True, env=env)
        self.assertEqual(ran.stdout, f"bh-stub dir={self.dir} env={alt} args=\n")
        # An explicit installation choice is not overridden by this one's manifest.
        ran = subprocess.run(
            [str(launcher), "--context", "c", "--dir", "/b", "status"],
            capture_output=True,
            text=True,
            env=env,
        )
        self.assertEqual(
            ran.stdout,
            f"bh-stub dir={self.dir} env= args=--context c --dir /b status\n",
        )
        ran = subprocess.run(
            [str(launcher)],
            capture_output=True,
            text=True,
            env={**env, "TENANT_ENV": "/m.env"},
        )
        self.assertEqual(ran.stdout, f"bh-stub dir={self.dir} env=/m.env args=\n")
        env["BAWTHUB_DIR"] = "/elsewhere"
        ran = subprocess.run([str(launcher)], capture_output=True, text=True, env=env)
        self.assertEqual(ran.stdout, "bh-stub dir=/elsewhere env= args=\n")

    def test_install_leaves_a_foreign_bh_or_another_installs_launcher(self):
        self.add_bh_stub()
        bin_dir = self.root / "home/.local/bin"
        bin_dir.mkdir(parents=True)
        launcher = bin_dir / "bh"
        launcher.write_text("#!/bin/sh\necho mine\n")
        path = f"{bin_dir}{os.pathsep}{self.bin}{os.pathsep}{os.environ['PATH']}"
        result = self.run_install("install", "--core-only", PATH=path)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(launcher.read_text(), "#!/bin/sh\necho mine\n")
        self.assertIn("was not written by this installer", result.stdout)
        self.assertFalse((self.root / "home/.profile").exists())
        # A launcher for another installation that still exists stays put.
        other = self.root / "other"
        (other / "deploy").mkdir(parents=True)
        (other / "deploy/bh").write_text("")
        launcher.write_text(
            f"#!/usr/bin/env bash\n# bawthub-cli-launcher\nBAWTHUB_CLI_HOME='{other}'\n"
        )
        result = self.run_install("update", PATH=path)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"BAWTHUB_CLI_HOME='{other}'", launcher.read_text())
        self.assertIn(f"bh --dir '{self.dir}' status", result.stdout)

    def test_core_failure_keeps_optional_parts_for_the_rerun(self):
        failed = self.run_install(FAKE_BOOTSTRAP_FAIL="1")
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual(self.bootstrap_calls().count("up"), 2)
        self.assertIn("\nVOICE=pocket\n", self.env_file.read_text())
        self.assertNotIn("\nAGENT_TOOLS=0\n", self.env_file.read_text())

    def test_update_failure_does_not_turn_parts_off(self):
        self.assertEqual(self.run_install().returncode, 0)
        (self.root / "home/bootstrap-calls").unlink()
        failed = self.run_install(FAKE_OPTIONAL_FAIL="1")
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual(self.bootstrap_calls().count("up"), 1)
        self.assertIn("\nVOICE=pocket\n", self.env_file.read_text())

    def test_preflight_failures_do_not_clone(self):
        cases = (
            ({"FAKE_DOCKER_DOWN": "1"}, "sudo systemctl enable --now docker"),
            ({"FAKE_DOCKER_DENIED": "1"}, "sudo usermod -aG docker $USER"),
            ({"FAKE_COMPOSE_MISSING": "1"}, "Compose v2"),
            ({"FAKE_MEMORY": "1024"}, "at least 2 GB"),
        )
        for env, expected in cases:
            with self.subTest(env=env):
                result = self.run_install(**env)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(expected, result.stderr)
                self.assertFalse(self.dir.exists())
                self.assertEqual(self.bootstrap_calls(), [])

    def test_hardware_report_rates_each_part_on_a_roomy_machine(self):
        result = self.run_install(FAKE_MEMORY=str(16 * 1024**3), FAKE_NCPU="8")
        self.assertEqual(result.returncode, 0, result.stderr)
        out = result.stdout
        self.assertIn("This computer", out)
        self.assertIn("Docker: 16.0 GB memory, 8 CPUs (x86_64)", out)
        for part in (
            "Chat and bots",
            "Voice replies",
            "Agent web tools",
            "Coding previews",
        ):
            self.assertRegex(out, rf"{part}\s+available")
        self.assertRegex(out, r"Dictation\s+available")
        self.assertRegex(out, r"GPU voice\s+not supported")
        self.assertNotIn("Raising it", out)

    def fake_gpu(self, free_mib: int):
        self._exe(
            self.bin / "nvidia-smi",
            f"#!/bin/sh\ncase \"$*\" in -L) echo 'GPU 0: Sample GPU' ;; *) echo {free_mib} ;; esac\n",
        )

    def install_facts(self) -> dict:
        path = self.dir / "deploy/.install-facts.json"
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        return json.loads(path.read_text())["install_facts"]

    def test_first_install_keeps_what_the_hardware_check_read(self):
        self._exe(
            self.bin / "nvidia-smi",
            "#!/bin/sh\ncase \"$*\" in -L) echo 'GPU 0: Sample' ;;\n"
            "*memory.total*) printf '8192, Small Card\\n24564, Big \"<Card>\" `9`\\n' ;;\n"
            "*) echo 30000 ;; esac\n",
        )
        result = self.run_install(
            FAKE_MEMORY=str(16 * 1024**3), FAKE_CDI_DEVICES="nvidia.com/gpu=all"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        facts = self.install_facts()
        self.assertEqual(facts["graphics"], "Big Card 9")
        self.assertEqual(facts["graphics_memory_gb"], 24)
        self.assertIs(facts["graphics_usable"], True)
        self.assertRegex(facts["system"], r"^Linux ")
        self.assertIsInstance(facts["memory_gb"], int)
        self.assertIsInstance(facts["disk_free_gb"], int)
        self.assertIn("account", facts)
        # A later run is not a first install and records nothing new.
        (self.dir / "deploy/.install-facts.json").unlink()
        self.assertEqual(self.run_install().returncode, 0)
        self.assertFalse((self.dir / "deploy/.install-facts.json").exists())

    def test_a_card_docker_cannot_use_is_kept_as_not_usable(self):
        self._exe(
            self.bin / "nvidia-smi",
            "#!/bin/sh\ncase \"$*\" in -L) echo 'GPU 0: Sample' ;;\n"
            "*memory.total*) echo '8192, Small Card' ;; *) echo 8000 ;; esac\n",
        )
        self.assertEqual(self.run_install().returncode, 0)
        facts = self.install_facts()
        self.assertEqual(facts["graphics"], "Small Card")
        self.assertNotIn("graphics_usable", facts)

    def test_gpu_that_can_run_moshi_is_set_up_by_default(self):
        self.fake_gpu(30000)
        result = self.run_install(
            FAKE_MEMORY=str(16 * 1024**3), FAKE_CDI_DEVICES="nvidia.com/gpu=all"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(result.stdout, r"GPU voice\s+available")
        self.assertRegex(self.env_file.read_text(), r"(?m)^GPU=1$")

    def test_gpu_off_flag_keeps_voice_on_the_cpu(self):
        self.fake_gpu(30000)
        result = self.run_install(
            "install",
            "--gpu",
            "off",
            FAKE_MEMORY=str(16 * 1024**3),
            FAKE_CDI_DEVICES="nvidia.com/gpu=all",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotRegex(self.env_file.read_text(), r"(?m)^GPU=1$")

    def test_gpu_without_docker_access_names_the_fix_and_stays_on_cpu(self):
        self.fake_gpu(30000)
        result = self.run_install(FAKE_MEMORY=str(16 * 1024**3))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(
            result.stdout, r"GPU voice\s+not available\s+Docker can't use the GPU"
        )
        self.assertNotRegex(self.env_file.read_text(), r"(?m)^GPU=1$")

    def test_small_gpu_is_not_offered_moshi(self):
        self.fake_gpu(8000)
        result = self.run_install(
            FAKE_MEMORY=str(16 * 1024**3), FAKE_CDI_DEVICES="nvidia.com/gpu=all"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(
            "Moshi needs 12 GB of free GPU memory (8000 MiB free)", result.stdout
        )
        self.assertNotRegex(self.env_file.read_text(), r"(?m)^GPU=1$")

    def test_small_docker_still_installs_core_and_names_next_steps(self):
        result = self.run_install(FAKE_MEMORY=str(int(3.5 * 1024**3)), FAKE_NCPU="2")
        self.assertEqual(result.returncode, 0, result.stderr)
        out = result.stdout
        self.assertRegex(out, r"Chat and bots\s+available")
        self.assertRegex(out, r"Voice replies\s+constrained\s+.*4 CPUs")
        self.assertRegex(out, r"Agent web tools\s+not recommended\s+.*Change settings")
        self.assertRegex(out, r"Coding previews\s+not recommended\s+.*HOUSES=0")
        self.assertIn("so they start off", result.stderr + out)
        self.assertEqual(self.manifest_settings()["VOICE"], "off")
        self.assertEqual(self.manifest_settings().get("AGENT_TOOLS", "1"), "1")
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_eight_gb_has_room_for_one_app_at_a_time(self):
        result = self.run_install(FAKE_MEMORY=str(int(7.8 * 1024**3)))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(result.stdout, r"Voice replies\s+available")
        self.assertRegex(result.stdout, r"Coding previews\s+constrained\s+.*10 GB")

    def test_arm_docker_marks_dictation_experimental(self):
        result = self.run_install(FAKE_ARCH="aarch64")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(
            result.stdout, r"Dictation\s+experimental\s+not yet verified on ARM"
        )

    def docker_store(self, gib: int) -> dict:
        root = self.root / "docker-root"
        root.mkdir(exist_ok=True)
        return {
            "FAKE_DOCKER_ROOT": str(root),
            "FAKE_DOCKER_DISK_KB": str(gib * 1024 * 1024),
        }

    def manifest_settings(self) -> dict:
        lines = self.env_file.read_text().splitlines()
        return dict(
            line.split("=", 1)
            for line in lines
            if line and not line.startswith("#") and "=" in line
        )

    def test_image_space_is_checked_where_docker_keeps_images(self):
        # A small checkout volume with a roomy Docker store installs.
        split = self.run_install(
            FAKE_DISK_KB=str(10 * 1024 * 1024), **self.docker_store(60)
        )
        self.assertEqual(split.returncode, 0, split.stderr)
        self.assertIn("Image storage: 60.0 GB free", split.stdout)
        self.assertEqual(self.manifest_settings()["VOICE"], "pocket")

    def test_first_install_needs_core_room_in_docker_storage_but_rerun_does_not(self):
        short = self.docker_store(10)
        result = self.run_install(FAKE_DISK_KB=str(60 * 1024 * 1024), **short)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("at least 15 GB where Docker keeps images", result.stderr)
        self.assertFalse(self.dir.exists())
        self.assertEqual(self.run_install().returncode, 0)
        rerun = self.run_install(**short)
        self.assertEqual(rerun.returncode, 0, rerun.stderr)

    def test_image_storage_short_for_add_ons_installs_core_only(self):
        result = self.run_install(**self.docker_store(20))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("chat and bots only", result.stderr + result.stdout)
        settings = self.manifest_settings()
        self.assertEqual((settings["VOICE"], settings["AGENT_TOOLS"]), ("off", "0"))
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_unmeasured_image_storage_says_where_to_check(self):
        result = self.run_install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Image storage: not visible from here", result.stdout)
        desktop = self.run_install(
            FAKE_DOCKER_OS="Docker Desktop", **self.docker_store(60)
        )
        self.assertIn("not visible from here", desktop.stdout)

    def test_remote_engine_storage_is_never_measured_locally(self):
        # Context names prove nothing; only the endpoint does.
        result = self.run_install(
            FAKE_DOCKER_ENDPOINT="ssh://builder.example.test",
            FAKE_DISK_KB=str(60 * 1024 * 1024),
            **self.docker_store(10),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("not visible from here", result.stdout)
        self.assertEqual(self.manifest_settings()["VOICE"], "pocket")

    def test_containerd_image_store_is_measured_at_containerd_root(self):
        # Images live under containerd's root there, not DockerRootDir (TASK-3233).
        store = self.docker_store(10)
        containerd = {
            "FAKE_DOCKER_DRIVER": "overlayfs",
            "FAKE_DOCKER_DRIVER_STATUS": "[[driver-type io.containerd.snapshotter.v1]]",
        }
        short = self.run_install(
            BAWTHUB_CONTAINERD_ROOT=store["FAKE_DOCKER_ROOT"], **containerd, **store
        )
        self.assertNotEqual(short.returncode, 0)
        self.assertIn("at least 15 GB where Docker keeps images", short.stderr)
        self.assertFalse(self.dir.exists())
        # No containerd root on this host: not measured, never guessed.
        missing = self.run_install(
            BAWTHUB_CONTAINERD_ROOT=str(self.root / "no-containerd"),
            **containerd,
            **store,
        )
        self.assertEqual(missing.returncode, 0, missing.stderr)
        self.assertIn("not visible from here", missing.stdout)

    def test_short_storage_wins_over_short_memory(self):
        result = self.run_install(
            FAKE_MEMORY=str(int(3.5 * 1024**3)), **self.docker_store(20)
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        settings = self.manifest_settings()
        self.assertEqual((settings["VOICE"], settings["AGENT_TOOLS"]), ("off", "0"))
        self.assertIn("image storage is short", result.stderr + result.stdout)

    def test_core_only_is_a_first_install_choice(self):
        result = self.run_install("install", "--core-only", **self.docker_store(60))
        self.assertEqual(result.returncode, 0, result.stderr)
        settings = self.manifest_settings()
        self.assertEqual((settings["VOICE"], settings["AGENT_TOOLS"]), ("off", "0"))
        again = self.run_install("install", "--core-only")
        self.assertNotEqual(again.returncode, 0)
        self.assertIn("Change settings", again.stderr)
        wrong = self.run_install("configure", "--core-only")
        self.assertIn("only for install", wrong.stderr)

    def test_disk_and_arch_preflight_fail_before_clone(self):
        self._exe(
            self.bin / "df",
            "#!/bin/sh\nprintf 'Filesystem blocks used avail\\ndisk 100 99 1\\n'\n",
        )
        result = self.run_install()
        self.assertIn("at least 5 GB", result.stderr)
        self.assertFalse(self.dir.exists())
        (self.bin / "df").unlink()
        self._exe(
            self.bin / "uname",
            '#!/bin/sh\ncase "$1" in -s) echo Linux;; -m) echo mips;; esac\n',
        )
        result = self.run_install()
        self.assertIn("ARM64", result.stderr)
        self.assertFalse(self.dir.exists())

    def test_no_terminal_code_leak_to_output_or_log(self):
        result = self.run_install(FAKE_SETUP="1", FAKE_LEGACY="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Setup code is in:", result.stdout)
        self.assertNotIn("sample-once-code", result.stdout + result.stderr)
        self.assertNotIn("sample-legacy-code", result.stdout + result.stderr)
        for path in (self.root / "home/.local/state/bawthub").glob("*.log"):
            self.assertNotIn("sample-once-code", path.read_text())
            self.assertNotIn("sample-legacy-code", path.read_text())

    def test_piped_launcher_prompts_on_real_tty_and_opens_setup(self):
        status, output = self.run_terminal(
            [("Choose [1]:", "1")],
            piped=True,
            FAKE_SETUP="1",
            NO_COLOR="",
            COLUMNS="40",
        )
        self.assertEqual(status, 0, output)
        self.assertIn("[ BawtHub ]", output)
        self.assertIn("/setup#code=sample-once-code", output)
        self.assertNotIn("\x1b[", output)
        self.assertEqual(self.bootstrap_calls(), ["up"])
        for path in (self.root / "home/.local/state/bawthub").glob("*.log"):
            self.assertNotIn("sample-once-code", path.read_text())

    def test_terminal_install_can_decline_the_free_name(self):
        self.stub_broker()
        status, output = self.run_terminal(
            [("Choose [1]:", "1"), ("free BawtHub HTTPS name", "n")],
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(status, 0, output)
        self.assertEqual(self.broker_calls(), "")
        self.assertNotIn("dns_bawthub", self.env_file.read_text())
        # What the service sees and publishes comes before the question.
        self.assertLess(
            output.index("Anyone can look up"), output.index("free BawtHub HTTPS name")
        )

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_explicit_install_in_a_terminal_asks_for_the_address(self):
        # What install.ps1 runs: "install" given, piped, in a terminal.
        self.stub_broker(friendly=True)
        broker = "https://broker.example.test"
        status, output = self.run_terminal(
            [
                ("free BawtHub HTTPS name", ""),
                ("Name [", "a--b"),
                ("Use 3 to 30", "Hub"),
            ],
            piped=True,
            args=("install", "--core-only"),
            BAWTHUB_LAN_NAME_API=broker,
        )
        self.assertEqual(status, 0, output)
        self.assertNotIn("Choose [1]:", output)
        # Only the name the person accepted goes to the service, never the
        # suggestion, which is two words and a number, not their login name.
        self.assertRegex(output, r"Press Enter to use [a-z]+-[a-z]+-\d\d, or")
        checked = re.findall(r"/v1/names/(\S+)", self.broker_calls())
        self.assertEqual(set(checked), {"hub"})
        self.assertIn("Setting up https://hub.names.example.test", output)
        self.assertIn("Settings > Updates, under Address", output)
        self.assertIn(
            "\nHTTPS_DOMAIN=hub.names.example.test\n", self.env_file.read_text()
        )
        # Running it again on this installation is a repair: nothing to ask.
        status, output = self.run_terminal(
            [], args=("install",), BAWTHUB_LAN_NAME_API=broker
        )
        self.assertEqual(status, 0, output)
        self.assertNotIn("Name [", output)

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_a_taken_name_and_one_not_allowed_are_said_apart(self):
        self.stub_broker(friendly=True)
        curl = self.bin / "curl"
        curl.write_text(
            curl.read_text().replace(
                "  */v1/names/*)",
                '  */v1/names/theirs) printf \'{"label":"theirs","available":false,"reason":"taken"}\' ;;\n'
                '  */v1/names/admin) printf \'{"label":"admin","available":false,"reason":"reserved"}\' ;;\n'
                "  */v1/names/*)",
            )
        )
        status, output = self.run_terminal(
            [
                ("free BawtHub HTTPS name", ""),
                ("Name [", "theirs"),
                ("theirs is taken; try another name.", "admin"),
                ("admin isn't allowed as a name; try another.", "hub"),
            ],
            piped=True,
            args=("install", "--core-only"),
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(status, 0, output)
        self.assertIn("Setting up https://hub.names.example.test", output)

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_explicit_install_asks_nothing_when_told_not_to(self):
        self.stub_broker(friendly=True)
        status, output = self.run_terminal(
            [],
            args=("install", "--core-only"),
            BAWTHUB_NONINTERACTIVE="1",
            BAWTHUB_LAN_NAME_API="https://broker.example.test",
        )
        self.assertEqual(status, 0, output)
        self.assertNotIn("free BawtHub HTTPS name", output)
        self.assertNotIn("Name [", output)
        self.assertEqual(self.broker_calls(), "")
        self.assertNotIn("dns_bawthub", self.env_file.read_text())

    @unittest.skipUnless(
        sys.platform.startswith("linux"), "Linux host route and timer fixtures"
    )
    def test_an_install_that_cannot_ask_says_what_the_name_service_gets_first(self):
        self.stub_broker()
        # Every call to the service notes whether the notice was out by then.
        curl = self.bin / "curl"
        curl.rename(self.bin / "curl-broker")
        shown = self.root / "shown"
        self._exe(
            curl,
            f'#!/bin/sh\ngrep -c "Anyone can look up" "{shown}" >> "$HOME/notice-first"\n'
            f'exec "{self.bin}/curl-broker" "$@"\n',
        )
        with shown.open("w") as err:
            result = subprocess.run(
                [
                    BASH,
                    str(self.src / "deploy/install.sh"),
                    "install",
                    "--core-only",
                    "--managed-https",
                ],
                env=self.install_env(
                    BAWTHUB_LAN_NAME_API="https://broker.example.test"
                ),
                stdout=subprocess.DEVNULL,
                stderr=err,
                start_new_session=True,
                timeout=60,
            )
        text = shown.read_text()
        self.assertEqual(result.returncode, 0, text)
        calls = (self.root / "home/notice-first").read_text().split()
        self.assertTrue(calls)
        self.assertEqual(set(calls), {"1"}, "the service was called before the notice")
        self.assertIn("name service at broker.example.test", text)
        self.assertNotIn("Cloudflare", text)

    def test_first_terminal_install_hands_off_bot_selection_to_browser(self):
        status, output = self.run_terminal(
            [("Choose [1]:", "1")], FAKE_PRESETS="1", FAKE_SETUP="1"
        )
        self.assertEqual(status, 0, output)
        self.assertIn("/setup#code=sample-once-code", output)
        self.assertNotIn("Choose your bots", output)
        self.assertNotIn("Numbers to create", output)
        self.assertFalse((self.root / "home/preset-calls").exists())
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_bot_pack_is_imported_from_stdin_on_install(self):
        pack = self.root / "pack.json"
        pack.write_text('{"pack": "mine", "presets": []}')
        result = self.run_install("install", "--bot-pack", str(pack), FAKE_PRESETS="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            (self.root / "home/preset-import").read_text(), pack.read_text()
        )
        calls = (self.root / "home/preset-calls").read_text().splitlines()
        self.assertEqual(
            calls, ["exec -i sample-app python -m llm_bawt.seeding.preset_cli import -"]
        )
        failed = self.run_install(
            "install",
            "--bot-pack",
            str(pack),
            FAKE_PRESETS="1",
            FAKE_PRESET_IMPORT_FAIL="1",
        )
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("Could not add the bots", failed.stderr)

    def test_bot_pack_is_checked_before_anything_runs(self):
        missing = self.run_install(
            "install", "--bot-pack", str(self.root / "nope.json")
        )
        self.assertIn("Cannot read the bot pack", missing.stderr)
        self.assertFalse(self.dir.exists())
        wrong = self.run_install(
            "configure", "--bot-pack", str(self.root / "nope.json")
        )
        self.assertIn("only for install or update", wrong.stderr)

    def test_terminal_quit_does_not_touch_installation(self):
        status, output = self.run_terminal([("Choose [1]:", "4")])
        self.assertEqual(status, 0, output)
        self.assertFalse(self.dir.exists())

    def test_helping_another_computer_installs_nothing_here(self):
        """The menu choice and the named action both hand over to install-helper.sh."""
        helper = self.src / "deploy/install-helper.sh"
        helper.write_text("echo helper ran\n")
        status, output = self.run_terminal([("Choose [1]:", "6")])
        self.assertEqual(status, 0, output)
        self.assertIn("helper ran", output)
        self.assertEqual(self.run_install("help-another").stdout.count("helper ran"), 1)
        # Piped (curl | bash), nothing is beside it: it comes from the release.
        release = self.root / "release"
        release.mkdir()
        helper.rename(release / "install-helper.sh")
        self.file_curl()
        status, output = self.run_terminal(
            [("Choose [1]:", "6")],
            piped=True,
            BAWTHUB_RELEASE_URL=f"file://{release}",
        )
        self.assertEqual(status, 0, output)
        self.assertIn("helper ran", output)
        self.assertFalse(self.dir.exists())
        self.assertEqual(self.bootstrap_calls(), [])

    def test_stop_helping_is_only_said_once_the_container_is_gone(self):
        """TASK-4948: Docker restarts the helper by itself, so one left behind still helps."""
        home, tools = self.root / "helper-home", self.root / "helper-bin"
        state = home / ".bawthub-helper/state"
        state.mkdir(parents=True)
        (state / "key").write_text("key")
        tools.mkdir()
        for name in ("systemctl", "launchctl"):
            (tools / name).write_text("#!/bin/sh\n")
        for name, docker, gone in (
            ("Docker stopped", 'case "$1" in info) ;; *) exit 1 ;; esac', False),
            ("still there", 'case "$1" in rm) exit 1 ;; ps) echo abc ;; esac', False),
            ("removed", "exit 0", True),
        ):
            with self.subTest(name):
                (tools / "docker").write_text(f"#!/bin/sh\n{docker}\n")
                for tool in tools.iterdir():
                    tool.chmod(0o755)
                result = subprocess.run(
                    ["bash", str(DEPLOY / "install-helper.sh"), "--remove"],
                    env={"HOME": str(home), "PATH": f"{tools}:{os.environ['PATH']}"},
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(result.returncode == 0, gone, result.stderr)
                self.assertEqual("no longer helps" in result.stdout, gone)
                self.assertEqual((state / "key").exists(), not gone)

    def installed(self, owner: str = "done", **extra: str) -> dict[str, Any]:
        """An installation whose web UI answers with this owner-setup state."""
        self.assertEqual(self.run_install().returncode, 0)
        self._exe(
            self.bin / "curl",
            '#!/bin/sh\ncase "$*" in */api/setup/owner) '
            f'echo \'{{"state":"{owner}"}}\' ;; esac\n',
        )
        return {"FAKE_FRONTEND": "running", "DISPLAY": ":9", **extra}

    def opened(self) -> str:
        """What the browser was asked to open; it is started in the background."""
        path = self.root / "home/opened"
        deadline = time.monotonic() + 5
        while not path.exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        return path.read_text().strip() if path.exists() else ""

    def assert_code_not_saved(self, code: str) -> None:
        for path in (self.root / "home/.local/state").rglob("*"):
            if path.is_file():
                self.assertNotIn(code, path.read_text(errors="replace"))

    def test_rerun_offers_to_finish_setup_while_there_is_no_owner(self):
        env = self.installed("pending")
        for piped in (False, True):
            with self.subTest(piped=piped):
                (self.root / "home/opened").unlink(missing_ok=True)
                status, output = self.run_terminal(
                    [("Choose [1]:", "")], piped=piped, **env
                )
                self.assertEqual(status, 0, output)
                self.assertIn("owner setup isn't finished", output)
                self.assertIn("1) Finish setup", output)
                link = "http://localhost:3000/setup#code=SAMP-CODE"
                self.assertIn(f"Finish owner setup: {link}", output)
                self.assertIn("One-time setup code: SAMP-CODE", output)
                self.assertEqual(self.opened(), link)
        self.assertEqual(self.bootstrap_calls(), ["up"])
        self.assert_code_not_saved("SAMP-CODE")

    def test_rerun_on_a_finished_install_offers_to_open_it(self):
        env = self.installed(FAKE_ORIGIN="https://hub.example.test")
        status, output = self.run_terminal([("Choose [1]:", "1")], **env)
        self.assertEqual(status, 0, output)
        self.assertIn("already installed on this computer, and running", output)
        self.assertIn("Address: https://hub.example.test", output)
        for item in ("1) Open BawtHub", "2) Update or repair", "3) Change settings"):
            self.assertIn(item, output)
        self.assertNotIn("SAMP-CODE", output)
        self.assertNotIn("setup isn't finished", output)
        self.assertEqual(self.opened(), "https://hub.example.test")
        # Quit is last, and changes nothing.
        status, output = self.run_terminal([("Choose [1]:", "6")], **env)
        self.assertEqual(status, 0, output)
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_rerun_menu_still_updates_and_changes_settings(self):
        env = self.installed()
        status, output = self.run_terminal([("Choose [1]:", "2")], **env)
        self.assertEqual(status, 0, output)
        self.assertEqual(self.bootstrap_calls(), ["up", "up"])
        status, output = self.run_terminal(
            [("Choose [1]:", "3"), ("Voice replies", "\x04")], **env
        )
        self.assertIn("Voice replies", output)

    def test_rerun_after_a_half_finished_install_offers_to_finish_it(self):
        env = self.installed()
        pending = self.env_file.parent / ".first-install-pending"
        pending.write_text("sample\n")
        status, output = self.run_terminal([("Choose [1]:", "5")], **env)
        self.assertEqual(status, 0, output)
        self.assertIn("did not finish", output)
        self.assertIn("1) Finish the install", output)
        self.assertNotIn("already installed", output)
        ran = self.run_install("open")
        self.assertNotEqual(ran.returncode, 0)
        self.assertIn("did not finish", ran.stderr)

    def test_open_with_nobody_at_the_screen_prints_no_code_and_opens_nothing(self):
        env = self.installed("pending")
        bh = self.env_file.parent / "bh"
        shutil.copy(DEPLOY / "bh", bh)
        ran = self.run_install("open", **env)
        self.assertEqual(ran.returncode, 0, ran.stderr)
        self.assertIn("Open: http://localhost:3000", ran.stdout)
        self.assertIn("run this in a terminal: bh open", ran.stdout)
        self.assertNotIn("SAMP-CODE", ran.stdout + ran.stderr)
        # An install from before `bh open` is not told to run it.
        bh.write_text("#!/bin/sh\n")
        older = self.run_install("open", **env).stdout
        self.assertNotIn("bh open", older)
        self.assertIn("To see this again, run the install line again.", older)
        settings: tuple[dict[str, Any], ...] = (
            {"BAWTHUB_NONINTERACTIVE": "1"},
            {"BAWTHUB_NO_BROWSER": "1"},
            {"DISPLAY": ""},
        )
        for off in settings:
            with self.subTest(off=off):
                status, output = self.run_terminal([], args=("open",), **{**env, **off})
                self.assertEqual(status, 0, output)
                self.assertNotIn("Opening it", output)
        self.assertFalse((self.root / "home/opened").exists())

    def test_open_facts_for_windows_never_hold_the_code(self):
        self.assertEqual(
            self.run_install("open", "--facts").stdout.split()[0], "STATE=none"
        )
        env = self.installed("pending")
        facts = self.run_install("open", "--facts", **env).stdout
        self.assertEqual(
            facts,
            "STATE=running\nADDRESS=http://localhost:3000\nSETUP=needed\nRETRY=\n",
        )
        link = self.run_install("open", "--link", **env).stdout
        self.assertEqual(link, "http://localhost:3000/setup#code=SAMP-CODE\n")
        stopped = self.run_install(
            "open", "--facts", **{**env, "FAKE_FRONTEND": "exited"}
        )
        self.assertIn("STATE=stopped\n", stopped.stdout)
        self.assertIn("SETUP=\n", stopped.stdout)

    def test_open_repeats_a_refused_address_and_reads_the_settings(self):
        # TASK-4893: it printed "env_file: unbound variable" into the note, and
        # said the microphone was unavailable whatever address was in use.
        env = self.installed()
        settings = self.env_file.read_text()
        for domain in ("", "hub.example.test"):
            with self.subTest(domain=domain):
                self.env_file.write_text(f"{settings}\nHTTPS_DOMAIN={domain}\n")
                (self.env_file.parent / ".lan-name.refused").write_text(
                    f"sample\nThe name is taken.\n{domain}\n"
                )
                ran = self.run_install("open", **env)
                self.assertEqual(ran.returncode, 0, ran.stderr)
                self.assertIn('"sample", was not set up', ran.stdout)
                self.assertNotIn("unbound", ran.stderr)
                note = "you can't use the microphone"
                self.assertEqual(note in ran.stdout, not domain)

    def test_a_kept_time_is_said_as_a_wait_on_a_computer_set_to_utc(self):
        env = self.installed()
        now = int(time.time())
        for ahead, said in (
            (17 * 3600, "Try again in about 17 hours."),
            (20 * 60 - 30, "Try again in about 20 minutes."),
            (-60, "Try again now."),
        ):
            with self.subTest(ahead=ahead):
                (self.env_file.parent / ".lan-name.refused").write_text(
                    f"sample\nTry again after @{now + ahead}. (Tried @{now - 7200}.)\n\n"
                )
                shown = self.run_install("open", TZ="UTC", **env).stdout
                self.assertIn(f"{said} (Tried about 2 hours ago.)", shown)
                self.assertNotIn("@", shown)

    def starting(self, env: dict[str, Any], silent: int) -> dict[str, Any]:
        """BawtHub's container came up just now and stays silent for some questions."""
        curl = self.bin / "curl"
        body = curl.read_text().split("\n", 1)[1]
        self._exe(
            curl,
            '#!/bin/sh\ncase "$*" in */api/setup/owner)\n'
            '  echo x >> "$HOME/asked"\n'
            f'  [ "$(wc -l < "$HOME/asked")" -gt {silent} ] || exit 7 ;; esac\n' + body,
        )
        docker = self.bin / "docker"
        body = docker.read_text().split("\n", 1)[1]
        self._exe(
            docker,
            '#!/bin/sh\ncase "$*" in "ps --filter id=web-container --format {{.Status}}")\n'
            '  echo "${FAKE_UP:-Up 40 seconds (health: starting)}"; exit ;; esac\n'
            + body,
        )
        self._exe(self.bin / "sleep", "#!/bin/sh\n")
        return env

    def test_a_bawthub_still_starting_is_not_taken_for_a_finished_setup(self):
        env = self.starting(self.installed("pending"), silent=8)
        facts = self.run_install("open", "--facts", **env).stdout
        self.assertEqual(
            facts,
            "WAIT=starting\nSTATE=running\nADDRESS=http://localhost:3000\n"
            "SETUP=needed\nRETRY=\n",
        )
        (self.root / "home/asked").unlink()
        self.assertEqual(
            self.run_install("open", "--link", **env).stdout,
            "http://localhost:3000/setup#code=SAMP-CODE\n",
        )
        (self.root / "home/asked").unlink()
        status, output = self.run_terminal([("Choose [1]:", "6")], **env)
        self.assertEqual(status, 0, output)
        self.assertIn("still starting", output)
        self.assertIn("1) Finish setup", output)
        # One that has been up for longer is broken, not starting: ask it briefly.
        (self.root / "home/asked").unlink()
        self.run_install("open", "--facts", FAKE_UP="Up 2 hours", **env)
        self.assertEqual((self.root / "home/asked").read_text().count("x"), 3)

    @unittest.skipUnless(os.path.exists("/proc/uptime"), "needs /proc/uptime")
    def test_a_clock_jump_does_not_end_the_wait_for_a_starting_bawthub(self):
        # TASK-5036: WSL can correct its clock by hours while the menu waits.
        env = self.starting(self.installed("pending"), silent=8)
        jump = self.root / "clock-jump.sh"
        jump.write_text("sleep() { SECONDS=$((SECONDS + 10800)); }\n")
        facts = self.run_install("open", "--facts", BASH_ENV=str(jump), **env).stdout
        self.assertIn("SETUP=needed\n", facts)

    def test_one_slow_answer_does_not_turn_the_address_into_localhost(self):
        env = self.installed("pending", FAKE_ORIGIN="https://hub.example.test")
        curl = self.bin / "curl"
        self._exe(
            curl,
            curl.read_text().replace(
                "*/api/setup/owner)",
                '*https://hub.*) [ -e "$HOME/slow" ] || { : > "$HOME/slow"; exit 28; } ;;'
                " */api/setup/owner)",
            ),
        )
        self._exe(self.bin / "sleep", "#!/bin/sh\n")
        shown = self.run_install("open", **env).stdout
        self.assertTrue((self.root / "home/slow").exists())
        self.assertIn("Open: https://hub.example.test", shown)
        self.assertNotIn("did not answer", shown)

    def test_an_address_that_does_not_answer_here_opens_localhost_and_says_why(self):
        env = self.installed("pending", FAKE_ORIGIN="https://hub.example.test")
        curl = self.bin / "curl"
        answers = curl.read_text().replace(
            "*/api/setup/owner)", "*https://hub.*) exit 6 ;; */api/setup/owner)"
        )
        self._exe(curl, answers)
        self._exe(self.bin / "sleep", "#!/bin/sh\n")
        status, output = self.run_terminal([], args=("open",), **env)
        self.assertEqual(status, 0, output)
        self.assertIn("Open: http://localhost:3000", output)
        self.assertIn("https://hub.example.test, did not answer from here", output)
        self.assertEqual(self.opened(), "http://localhost:3000/setup#code=SAMP-CODE")
        # Nothing answers: say so first, keep the address, open nothing.
        (self.root / "home/opened").unlink()
        self._exe(curl, "#!/bin/sh\nexit 7\n")
        status, said = self.run_terminal([], args=("open",), **env)
        self.assertEqual(status, 0, said)
        self.assertIn("neither address answered from this computer", said)
        self.assertIn("Address: https://hub.example.test", said)
        self.assertNotIn("Open:", said)
        self.assertNotIn("in your browser", said)
        self.assertFalse((self.root / "home/opened").exists())
        self.assertEqual(self.run_install("open", "--link", **env).stdout, "")

    def test_an_install_nothing_answers_at_is_not_called_ready(self):
        curl = self.bin / "curl"
        body = curl.read_text().split("\n", 1)[1]
        self._exe(
            curl,
            '#!/bin/bash\ncase "$*" in *--max-time\\ 8*/api/health) exit 7 ;; esac\n'
            + body,
        )
        self._exe(self.bin / "sleep", "#!/bin/sh\n")
        status, output = self.run_terminal(
            [("Choose [1]:", "1")], piped=True, FAKE_SETUP="1", DISPLAY=":9"
        )
        self.assertEqual(status, 0, output)
        self.assertIn("installed, but it didn't answer from this computer", output)
        self.assertIn("run bh open to check again", output)
        self.assertIn("Address: http://localhost:3000", output)
        for wrong in ("BawtHub is ready", "setup code", "/setup", "in your browser"):
            self.assertNotIn(wrong, output)
        self.assertFalse((self.root / "home/opened").exists())

    def test_a_first_install_opens_the_setup_link_and_survives_a_bad_browser(self):
        self._exe(
            self.bin / "xdg-open", '#!/bin/sh\necho "$*" >> "$HOME/opened"\nexit 4\n'
        )
        status, output = self.run_terminal(
            [("Choose [1]:", "1")], piped=True, FAKE_SETUP="1", DISPLAY=":9"
        )
        self.assertEqual(status, 0, output)
        self.assertEqual(
            self.opened(), "http://localhost:3000/setup#code=sample-once-code"
        )
        self.assert_code_not_saved("sample-once-code")

    def test_configure_without_options_asks_in_a_terminal(self):
        env = self.installed()
        _, output = self.run_terminal(
            [("Voice replies", "\x04")], args=("configure",), **env
        )
        self.assertIn("Voice replies", output)
        self.assertNotIn("Choose [1]:", output)

    def test_noninteractive_env_bypasses_menu_with_tty(self):
        status, output = self.run_terminal([], BAWTHUB_NONINTERACTIVE="1")
        self.assertEqual(status, 0, output)
        self.assertNotIn("Choose [1]:", output)
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_configure_only_supported_values_preserving_secrets_and_pins(self):
        self.assertEqual(self.run_install().returncode, 0)
        before = self.env_file.read_text()
        result = self.run_install(
            "configure",
            "--voice",
            "off",
            "--microphone",
            "off",
            "--agent-tools",
            "off",
            "--port",
            "3010",
            "--lan-address",
            "tenant.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        after = self.env_file.read_text()
        for line in before.splitlines():
            if "_IMAGE_REF=" in line and not line.startswith("CPU_STT_IMAGE_REF="):
                self.assertIn(line, after)
        self.assertIn("\nVOICE=off\n", after)
        self.assertNotIn("\nCPU_STT_IMAGE_REF=", after)
        self.assertIn("\n#CPU_STT_IMAGE_REF=ghcr.io/", after)
        self.assertIn("\nFRONTEND_PORT=3010\n", after)
        self.assertIn("\nFRONTEND_HOST=tenant.example.test\n", after)
        self.assertIn("\nAGENT_TOOLS=0\n", after)
        self.assertEqual(
            self.env_file.with_name("tenant.env.before-settings").read_text(), before
        )
        result = self.run_install("configure", "--microphone", "on")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("CPU_STT_IMAGE_REF=ghcr.io/", self.env_file.read_text())
        self.assertIn("http://tenant.example.test:3010", result.stdout)

    def test_configure_rejects_invalid_values_without_partial_write(self):
        self.assertEqual(self.run_install().returncode, 0)
        before = self.env_file.read_text()
        for option, value in (
            ("--port", "0"),
            ("--port", "65536"),
            ("--voice", "unknown"),
            ("--lan-address", "$(touch bad)"),
        ):
            with self.subTest(option=option, value=value):
                result = self.run_install("configure", "--voice", "off", option, value)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.env_file.read_text(), before)

    def test_configure_custom_origin_refuses_mismatched_address(self):
        self.assertEqual(self.run_install().returncode, 0)
        before = (
            self.env_file.read_text() + "\nAGENT_ORIGIN=https://tenant.example.test\n"
        )
        self.env_file.write_text(before)
        result = self.run_install("configure", "--port", "3010")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("custom sign-in origins", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)

    def test_configure_menu_keeps_current_defaults(self):
        self.assertEqual(self.run_install().returncode, 0)
        before = self.env_file.read_text()
        status, output = self.run_terminal(
            [
                ("Choose [1]:", "2"),
                ("Voice replies", ""),
                ("Microphone input", ""),
                ("Agent browser", ""),
                ("Web port", ""),
                ("LAN address", ""),
                ("Sign-in mode", ""),
                ("Owner-authorized bot inspection", ""),
                ("Keep a login for bots on this computer", ""),
                ("HTTPS name", ""),
            ]
        )
        self.assertEqual(status, 0, output)
        self.assertIn("Sign-in mode (signin/trusted-lan) [signin]", output)
        self.assertEqual(self.env_file.read_text(), before)
        self.assertEqual(self.bootstrap_calls(), ["up", "paths"])

    def test_configure_menu_shows_recorded_access_and_confirms_turning_it_off(self):
        self.assertEqual(self.run_install().returncode, 0)
        (self.env_file.parent / ".access").write_text("signin\n")
        answers = [
            ("Choose [1]:", "2"),
            ("Voice replies", ""),
            ("Microphone input", ""),
            ("Agent browser", ""),
            ("Web port", ""),
            ("LAN address", ""),
            ("Sign-in mode", "trusted-lan"),
        ]
        # Declining keeps sign-in on and changes nothing.
        inspection = ("Owner-authorized bot inspection", "")
        host = ("Keep a login for bots on this computer", "")
        https = ("HTTPS name", "")
        status, output = self.run_terminal(
            answers + [("Turn off sign-in", ""), inspection, host, https]
        )
        self.assertEqual(status, 0, output)
        self.assertNotIn("\nACCESS=", self.env_file.read_text())
        status, output = self.run_terminal(
            answers + [("Turn off sign-in", "y"), inspection, host, https]
        )
        self.assertEqual(status, 0, output)
        self.assertIn("\nACCESS=trusted-lan\n", self.env_file.read_text())
        self.assertIn("Sign-in: off.", output)

    def test_configure_access_and_address_report_effective_sign_in(self):
        self.assertEqual(self.run_install().returncode, 0)
        result = self.run_install(
            "configure", "--lan-address", "tenant.example.test", "--access", "signin"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        text = self.env_file.read_text()
        self.assertIn("\nFRONTEND_HOST=tenant.example.test\n", text)
        self.assertIn("\nACCESS=signin\n", text)
        self.assertIn(
            "Sign-in: everyone signs in at http://tenant.example.test:3000",
            result.stdout,
        )
        self.assertIn("Passkeys need HTTPS at this address", result.stdout)
        self.assertIn("Passkeys added at the old address", result.stdout)
        # Same address again: no passkey-loss warning.
        result = self.run_install("configure", "--lan-address", "tenant.example.test")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("old address", result.stdout)
        result = self.run_install("configure", "--access", "open")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("\nACCESS=signin\n", self.env_file.read_text())

    def https_credentials(
        self,
        text: str = "PORKBUN_API_KEY=pk1-sample\nPORKBUN_SECRET_API_KEY=sk1-sample\n",
    ) -> Path:
        path = self.root / "dns-keys.env"
        path.write_text(text)
        return path

    def test_configure_https_saves_domain_provider_and_owner_only_credentials(self):
        self.assertEqual(self.run_install().returncode, 0)
        result = self.run_install(
            "configure",
            "--https-domain",
            "Hub.Example.Test",
            "--https-dns",
            "porkbun",
            "--https-credentials",
            str(
                self.https_credentials(
                    "# keys\r\nPORKBUN_API_KEY=pk1-sample\r\n\nPORKBUN_SECRET_API_KEY=sk1-sample\n"
                )
            ),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        text = self.env_file.read_text()
        self.assertIn("\nHTTPS_DOMAIN=hub.example.test\n", text)
        self.assertIn("\nHTTPS_DNS_PROVIDER=dns_porkbun\n", text)
        saved = self.env_file.parent / "https-dns.env"
        self.assertEqual(
            saved.read_text(),
            "PORKBUN_API_KEY=pk1-sample\nPORKBUN_SECRET_API_KEY=sk1-sample\n",
        )
        self.assertEqual(saved.stat().st_mode & 0o777, 0o600)
        self.assertIn("Open: https://hub.example.test", result.stdout)
        self.assertNotIn("Passkeys need HTTPS", result.stdout)
        self.assertIn("Passkeys added at the old address", result.stdout)
        for stream in (result.stdout, result.stderr):
            self.assertNotIn("sk1-sample", stream)
        # The saved keys carry over; off turns HTTPS off and keeps them.
        result = self.run_install("configure", "--https-domain", "other.example.test")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("\nHTTPS_DOMAIN=other.example.test\n", self.env_file.read_text())
        # Mixed-case provider keys (Cloudflare's CF_Token) are accepted.
        result = self.run_install(
            "configure",
            "--https-dns",
            "cloudflare",
            "--https-credentials",
            str(self.https_credentials("CF_Token=cf-sample\n")),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("\nHTTPS_DNS_PROVIDER=dns_cf\n", self.env_file.read_text())
        self.assertEqual(saved.read_text(), "CF_Token=cf-sample\n")
        result = self.run_install("configure", "--https-domain", "off")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("\nHTTPS_DOMAIN=\n", self.env_file.read_text())
        self.assertTrue(saved.exists())

    def test_https_keys_that_did_not_start_are_taken_back(self):
        self.assertEqual(self.run_install().returncode, 0)
        saved = self.env_file.parent / "https-dns.env"
        https = ("configure", "--https-domain", "hub.example.test", "--port", "3111")
        porkbun = "PORKBUN_API_KEY=pk1\nPORKBUN_SECRET_API_KEY=sk1\n"
        # None before: none after.
        failed = self.run_install(
            *https,
            "--https-dns",
            "porkbun",
            "--https-credentials",
            str(self.https_credentials(porkbun)),
            FAKE_BAD_PORT="3111",
        )
        self.assertEqual(failed.returncode, 1, failed.stderr)
        self.assertFalse(saved.exists())
        # The working keys come back.
        saved.write_text("CF_Token=working\n")
        saved.chmod(0o600)
        failed = self.run_install(
            *https,
            "--https-dns",
            "porkbun",
            "--https-credentials",
            str(self.https_credentials(porkbun)),
            FAKE_BAD_PORT="3111",
        )
        self.assertEqual(failed.returncode, 1, failed.stderr)
        self.assertEqual(saved.read_text(), "CF_Token=working\n")
        self.assertEqual(saved.stat().st_mode & 0o777, 0o600)

    def test_configure_https_refuses_incomplete_requests_without_changes(self):
        self.assertEqual(self.run_install().returncode, 0)
        good = str(self.https_credentials())
        bad = self.root / "bad.env"
        bad.write_text("PORKBUN_API_KEY = has spaces\n")
        self.env_file.write_text(
            self.env_file.read_text()
            + "BAWTHUB_AUTH_URL=http://lan.example.test:3000\n"
        )
        before = self.env_file.read_text()
        for args, message in (
            (("--https-domain", "hub.example.test"), "needs the DNS host"),
            (
                ("--https-domain", "hub.example.test", "--https-dns", "cloudflare"),
                "API keys",
            ),
            (
                ("--https-dns", "porkbun", "--https-credentials", good),
                "HTTPS needs a name",
            ),
            (("--https-port", "8443"), "HTTPS needs a name"),
            (
                (
                    "--https-domain",
                    "localhost",
                    "--https-dns",
                    "cloudflare",
                    "--https-credentials",
                    good,
                ),
                "Unsupported setting",
            ),
            (
                (
                    "--https-domain",
                    "10.0.0.5",
                    "--https-dns",
                    "cloudflare",
                    "--https-credentials",
                    good,
                ),
                "Unsupported setting",
            ),
            (
                (
                    "--https-domain",
                    "hub.example.test",
                    "--https-dns",
                    "dns_$(id)",
                    "--https-credentials",
                    good,
                ),
                "Unsupported setting",
            ),
            (
                (
                    "--https-domain",
                    "hub.example.test",
                    "--https-dns",
                    "porkbun",
                    "--https-credentials",
                    str(bad),
                ),
                "Unsupported setting",
            ),
            (
                (
                    "--https-domain",
                    "hub.example.test",
                    "--https-dns",
                    "porkbun",
                    "--https-credentials",
                    good,
                ),
                "BAWTHUB_AUTH_URL",
            ),
        ):
            with self.subTest(args=args):
                result = self.run_install("configure", *args)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertEqual(self.env_file.read_text(), before)
                self.assertFalse((self.env_file.parent / "https-dns.env").exists())
        result = self.run_install("install", "--https-domain", "hub.example.test")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("is for configure", result.stderr)

    def test_configure_https_port_is_saved_printed_and_must_be_free(self):
        self.assertEqual(self.run_install().returncode, 0)
        creds = str(self.https_credentials())
        base = ("--https-domain", "hub.example.test", "--https-dns", "porkbun")
        before = self.env_file.read_text()
        # Another program on the port: a published container, or a host
        # listener (an on-host UniFi controller, say). Nothing changes.
        for extra, listener in (
            ({"FAKE_PUBLISHED_PORTS": "0.0.0.0:8443->8443/tcp"}, None),
            ({}, (8443, "0A")),
        ):
            with self.subTest(extra=extra, listener=listener):
                self.write_listeners("tcp", *([listener] if listener else []))
                result = self.run_install(
                    "configure",
                    *base,
                    "--https-credentials",
                    creds,
                    "--https-port",
                    "8443",
                    **extra,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Port 8443 is already in use", result.stderr)
                self.assertIn("--https-port", result.stderr)
                self.assertEqual(self.env_file.read_text(), before)
                self.assertFalse((self.env_file.parent / "https-dns.env").exists())
        self.write_listeners("tcp")
        # The tenant's own ports after this request: the app's 8642 is free
        # to other programs (loopback) but still taken by the tenant, and a
        # port moved in the same request counts too.
        for port, others, message in (
            ("3000", (), "HTTPS port and FRONTEND_PORT"),
            ("8642", (), "HTTPS port and SERVICE_PORT"),
            ("8443", ("--service-port", "8443"), "HTTPS port and SERVICE_PORT"),
            ("3102", (), "coding preview port"),
            ("70000", (), "Unsupported setting"),
        ):
            with self.subTest(port=port, others=others):
                result = self.run_install(
                    "configure",
                    *base,
                    "--https-credentials",
                    creds,
                    "--https-port",
                    port,
                    *others,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertEqual(self.env_file.read_text(), before)
        result = self.run_install(
            "configure", *base, "--https-credentials", creds, "--https-port", "08443"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("\nHTTPS_PORT=8443\n", self.env_file.read_text())
        self.assertIn("Open: https://hub.example.test:8443", result.stdout)
        # Rerunning while this installation's own HTTPS proxy holds the port
        # is fine, even with Docker Desktop's matching host listener.
        self.write_listeners("tcp", (8443, "0A"))
        result = self.run_install(
            "configure",
            "--https-domain",
            "hub.example.test",
            FAKE_PUBLISHED_PORTS="0.0.0.0:8443->443/tcp",
            FAKE_OWN_PORTS="0.0.0.0:8443->443/tcp, [::]:8443->443/tcp",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Open: https://hub.example.test:8443", result.stdout)
        # Only the proxy's own 443 binding is exempt.
        before = self.env_file.read_text()
        result = self.run_install(
            "configure",
            "--https-domain",
            "hub.example.test",
            FAKE_PUBLISHED_PORTS="127.0.0.1:8443->8642/tcp",
            FAKE_OWN_PORTS="127.0.0.1:8443->8642/tcp",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Port 8443 is already in use", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        self.write_listeners("tcp")
        # Moving another port onto the HTTPS port is refused too.
        result = self.run_install("configure", "--port", "8443")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("HTTPS port and FRONTEND_PORT", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        result = self.run_install("configure", "--port", "3001")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("\nFRONTEND_PORT=3001\n", self.env_file.read_text())
        # A saved port with a leading zero is decimal, as bootstrap reads it.
        text = self.env_file.read_text()
        for saved, web, refused in (("07777", "7777", True), ("08443", "3002", False)):
            with self.subTest(saved=saved, web=web):
                self.env_file.write_text(
                    text.replace("\nHTTPS_PORT=8443\n", f"\nHTTPS_PORT={saved}\n")
                )
                before = self.env_file.read_text()
                result = self.run_install("configure", "--port", web)
                if refused:
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("HTTPS port and FRONTEND_PORT", result.stderr)
                    self.assertEqual(self.env_file.read_text(), before)
                else:
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertIn(f"\nFRONTEND_PORT={web}\n", self.env_file.read_text())
        self.env_file.write_text(text)
        result = self.run_install("configure", "--https-port", "443")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Open: https://hub.example.test\n", result.stdout)

    def test_configure_https_keeps_a_pinned_passkey_domain_valid(self):
        self.assertEqual(self.run_install().returncode, 0)
        creds = str(self.https_credentials())
        self.env_file.write_text(
            self.env_file.read_text()
            + "ACCESS=signin\nBAWTHUB_AUTH_PASSKEY_DOMAIN=old.example.test\n"
        )
        before = self.env_file.read_text()
        https = ("--https-dns", "porkbun", "--https-credentials", creds)
        result = self.run_install(
            "configure", "--https-domain", "new.example.test", *https
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("pins passkeys to old.example.test", result.stderr)
        self.assertIn("does not cover new.example.test", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        self.assertFalse((self.env_file.parent / "https-dns.env").exists())
        # A name under the pinned domain is fine.
        result = self.run_install(
            "configure", "--https-domain", "hub.old.example.test", *https
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        # Going back to plain HTTP checks the address it falls back to.
        before = self.env_file.read_text()
        result = self.run_install("configure", "--https-domain", "off")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not cover localhost", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        result = self.run_install(
            "configure",
            "--https-domain",
            "off",
            "--lan-address",
            "lan.old.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        # Without sign-in there are no passkeys to protect.
        result = self.run_install(
            "configure",
            "--access",
            "trusted-lan",
            "--lan-address",
            "other.example.test",
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_passkey_preflight_reads_the_manifest_like_bootstrap(self):
        self.assertEqual(self.run_install().returncode, 0)
        creds = str(self.https_credentials())
        https = ("--https-dns", "porkbun", "--https-credentials", creds)
        original = self.env_file.read_text() + "ACCESS=signin\n"
        # An exported pin counts (bootstrap sources the manifest) ...
        self.env_file.write_text(
            original + "export BAWTHUB_AUTH_PASSKEY_DOMAIN=old.example.test\n"
        )
        before = self.env_file.read_text()
        result = self.run_install(
            "configure", "--https-domain", "hub.example.test", *https
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not cover hub.example.test", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        # ... and so does one inherited from the environment.
        self.env_file.write_text(original)
        result = self.run_install(
            "configure",
            "--https-domain",
            "hub.example.test",
            *https,
            BAWTHUB_AUTH_PASSKEY_DOMAIN="old.example.test",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("pins passkeys to old.example.test", result.stderr)
        # The sign-in mode is the sourced one too: a later export wins.
        self.env_file.write_text(
            original.replace("ACCESS=signin\n", "ACCESS=trusted-lan\n")
            + "export ACCESS=signin\n"
            + "BAWTHUB_AUTH_PASSKEY_DOMAIN=old.example.test\n"
        )
        before = self.env_file.read_text()
        result = self.run_install(
            "configure", "--https-domain", "hub.example.test", *https
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not cover hub.example.test", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        # A requested mode is checked as the edited manifest will source it:
        # a later export still turns sign-in on.
        self.env_file.write_text(
            original + "export ACCESS=signin\n"
            "BAWTHUB_AUTH_PASSKEY_DOMAIN=old.example.test\n"
        )
        before = self.env_file.read_text()
        result = self.run_install(
            "configure",
            "--access",
            "trusted-lan",
            "--https-domain",
            "hub.example.test",
            *https,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not cover hub.example.test", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        self.assertEqual(list(self.env_file.parent.glob("*.preflight-*")), [])
        # A trailing shell comment is not part of the value.
        self.env_file.write_text(
            original
            + "BAWTHUB_AUTH_PASSKEY_DOMAIN=example.test # shared relying party\n"
        )
        result = self.run_install(
            "configure", "--https-domain", "hub.example.test", *https
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_passkey_preflight_leaves_no_private_copies_when_a_write_fails(self):
        self.assertEqual(self.run_install().returncode, 0)
        self.env_file.write_text(
            self.env_file.read_text()
            + "ACCESS=signin\nBAWTHUB_AUTH_PASSKEY_DOMAIN=example.test\n"
        )
        before = self.env_file.read_text()
        real_mv = subprocess.run(
            ["sh", "-c", "command -v mv"], capture_output=True, text=True
        ).stdout.strip()
        self._exe(
            self.bin / "mv",
            "#!/bin/sh\nfor last; do :; done\n"
            'case "$last" in *.preflight-*) exit 1 ;; esac\n'
            f'exec {real_mv} "$@"\n',
        )
        result = self.run_install(
            "configure",
            "--https-domain",
            "hub.example.test",
            "--https-dns",
            "porkbun",
            "--https-credentials",
            str(self.https_credentials()),
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.env_file.read_text(), before)
        self.assertEqual(list(self.env_file.parent.glob("*.preflight-*")), [])

    def test_configure_menu_asks_for_https_keys_without_echoing_them(self):
        self.assertEqual(self.run_install().returncode, 0)
        status, output = self.run_terminal(
            [
                ("Choose [1]:", "2"),
                ("Voice replies", ""),
                ("Microphone input", ""),
                ("Agent browser", ""),
                ("Web port", ""),
                ("LAN address", ""),
                ("Sign-in mode", ""),
                ("Owner-authorized bot inspection", ""),
                ("Keep a login for bots on this computer", ""),
                ("HTTPS name", "hub.example.test"),
                ("HTTPS port [443]:", "8443"),
                ("DNS host [1]:", "2"),
                ("PORKBUN_API_KEY (hidden):", "pk1-typed"),
                ("PORKBUN_SECRET_API_KEY (hidden):", "sk1-typed"),
            ]
        )
        self.assertEqual(status, 0, output)
        self.assertNotIn("sk1-typed", output)
        self.assertNotIn("pk1-typed", output)
        text = self.env_file.read_text()
        self.assertIn("\nHTTPS_DOMAIN=hub.example.test\n", text)
        self.assertIn("\nHTTPS_DNS_PROVIDER=dns_porkbun\n", text)
        self.assertIn("\nHTTPS_PORT=8443\n", text)
        saved = self.env_file.parent / "https-dns.env"
        self.assertEqual(
            saved.read_text(),
            "PORKBUN_API_KEY=pk1-typed\nPORKBUN_SECRET_API_KEY=sk1-typed\n",
        )
        self.assertEqual(saved.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(
            "sk1-typed", (self.root / "home").joinpath("bootstrap-calls").read_text()
        )

    def test_configure_bot_inspection_needs_sign_in(self):
        # TASK-2523: inspection is granted from a signed-in owner session.
        self.assertEqual(self.run_install().returncode, 0)
        result = self.run_install(
            "configure", "--access", "signin", "--bot-inspection", "on"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("\nBOT_INSPECTION=1\n", self.env_file.read_text())
        before = self.env_file.read_text()
        ups = self.bootstrap_calls().count("up")
        for args, message in (
            (("--access", "trusted-lan"), "Bot inspection needs sign-in"),
            (("--bot-inspection", "maybe"), "Unsupported setting: BOT_INSPECTION"),
        ):
            with self.subTest(args=args):
                result = self.run_install("configure", *args)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr + result.stdout)
                self.assertEqual(self.env_file.read_text(), before)
        # Refusals start nothing (a read-only `paths` lookup is fine).
        self.assertEqual(self.bootstrap_calls().count("up"), ups)
        result = self.run_install(
            "configure", "--access", "trusted-lan", "--bot-inspection", "off"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("\nBOT_INSPECTION=0\n", self.env_file.read_text())

    def test_configure_host_access_flag(self):
        # TASK-2932: the installer turns bots' host access on or off.
        self.assertEqual(self.run_install().returncode, 0)
        for flag, line in (("off", "\nHOST_ACCESS=0\n"), ("on", "\nHOST_ACCESS=1\n")):
            result = self.run_install("configure", "--host-access", flag)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(line, self.env_file.read_text())
            self.assertEqual(
                "configure --host-access off" in result.stdout,
                flag == "on",
                result.stdout,
            )
        before = self.env_file.read_text()
        result = self.run_install("configure", "--host-access", "maybe")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Unsupported setting: HOST_ACCESS", result.stderr + result.stdout)
        self.assertEqual(self.env_file.read_text(), before)

    def test_the_summary_says_whether_bots_can_use_this_computer(self):
        # TASK-4384: the closing text follows the setting BawtHub reports.
        lines = {
            "off": "They can't use this computer until you allow it in BawtHub.",
            "on": "Your bots can run commands and Docker on this computer as you.",
            "": "Your bots can use this computer only while BawtHub allows it.",
        }
        for state in ("off", "on", ""):  # a new install first, then reruns
            with self.subTest(state=state):
                result = self.run_install(FAKE_COMPUTER_ACCESS=state)
                self.assertEqual(result.returncode, 0, result.stderr)
                for other, line in lines.items():
                    self.assertEqual(line in result.stdout, other == state, line)

    def test_configure_access_refuses_a_contradicting_session_override(self):
        self.assertEqual(self.run_install().returncode, 0)
        original = self.env_file.read_text()
        # (manifest line, inherited environment, requested mode, effective value)
        cases = (
            ("BAWTHUB_AUTH_SESSIONS=off\n", None, "signin", "off"),
            ("BAWTHUB_AUTH_SESSIONS=on\n", None, "trusted-lan", "on"),
            # Shell syntax the manifest allows: a trailing comment.
            (
                "BAWTHUB_AUTH_SESSIONS=on # keep web sessions on\n",
                None,
                "trusted-lan",
                "on",
            ),
            ("BAWTHUB_AUTH_SESSIONS=enroll\n", None, "signin", "enroll"),
            ("BAWTHUB_AUTH_SESSIONS=enroll\n", None, "trusted-lan", "enroll"),
            # Inherited from the caller's environment, absent from the manifest.
            ("", "off", "signin", "off"),
        )
        for line, inherited, access, effective in cases:
            with self.subTest(line=line, inherited=inherited, access=access):
                self.env_file.write_text(original + line)
                before = self.env_file.read_text()
                calls = self.bootstrap_calls()
                extra = {"BAWTHUB_AUTH_SESSIONS": inherited} if inherited else {}
                result = self.run_install("configure", "--access", access, **extra)
                output = result.stderr + result.stdout
                self.assertNotEqual(result.returncode, 0, output)
                self.assertIn(f"BAWTHUB_AUTH_SESSIONS={effective}", output)
                self.assertIn("no settings changed", output)
                self.assertEqual(self.env_file.read_text(), before)
                self.assertNotIn("up", self.bootstrap_calls()[len(calls) :])

    def test_summary_reports_effective_sessions_not_the_mode(self):
        self.assertEqual(self.run_install().returncode, 0)
        # Override already present (hand-edited): a rerun reports what the
        # frontend actually has and names the conflict.
        self.env_file.write_text(
            self.env_file.read_text() + "ACCESS=signin\nBAWTHUB_AUTH_SESSIONS=off\n"
        )
        result = self.run_install("configure", "--port", "3001")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Sign-in: off.", result.stdout)
        self.assertIn("overrides sign-in mode signin", result.stdout)
        self.assertNotIn("everyone signs in", result.stdout)

    def test_summary_shows_enrollment_and_unknown_session_values(self):
        self.assertEqual(self.run_install().returncode, 0)
        original = self.env_file.read_text()
        self.env_file.write_text(
            original + "ACCESS=signin\nBAWTHUB_AUTH_SESSIONS=enroll\n"
        )
        result = self.run_install("configure", "--port", "3001")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Sign-in: being set up (enroll)", result.stdout)
        self.assertNotIn("Sign-in: off", result.stdout)
        self.env_file.write_text(
            original + "ACCESS=signin\nBAWTHUB_AUTH_SESSIONS=maybe\n"
        )
        result = self.run_install("configure", "--port", "3002")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("unrecognized BAWTHUB_AUTH_SESSIONS=maybe", result.stdout)
        self.assertNotIn("Sign-in: off", result.stdout)

    def test_uninstall_keep_data_and_explicit_action_do_not_prompt(self):
        self.assertEqual(self.run_install().returncode, 0)
        before = self.env_file.read_text()
        result = self.run_install("uninstall")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        self.assertEqual(self.bootstrap_calls(), ["up", "paths", "down"])
        calls = (self.root / "home/docker-calls").read_text()
        self.assertNotIn("volume rm", calls)
        self.assertNotIn("image rm", calls)

    def test_wipe_wrong_confirmation_changes_nothing(self):
        self.assertEqual(self.run_install().returncode, 0)
        result = self.run_install("uninstall", "--wipe", "--confirm", "another-tenant")
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(self.env_file.exists())
        self.assertEqual(self.bootstrap_calls(), ["up", "paths"])
        self.assertNotIn("volume rm", (self.root / "home/docker-calls").read_text())

    def test_wipe_only_project_resources_and_exact_secrets_dir(self):
        self.add_bh_stub()
        self.assertEqual(self.run_install().returncode, 0)
        launcher = self.root / "home/.local/bin/bh"
        self.assertTrue(launcher.exists())
        secret = self.root / "home/.config/bawthub/sample"
        other = secret.parent / "other"
        secret.mkdir(parents=True)
        other.mkdir()
        (other / "keep").write_text("other tenant")
        (self.root / "home/docker-calls").unlink()
        result = self.run_install(
            "uninstall", "--wipe", "--confirm", "sample", FAKE_SECRETS=str(secret)
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.dir.exists())
        self.assertFalse(secret.exists())
        self.assertFalse(launcher.exists())
        self.assertEqual((other / "keep").read_text(), "other tenant")
        calls = (self.root / "home/docker-calls").read_text()
        self.assertIn("rm -f sample-container", calls)
        self.assertIn("volume rm sample-volume", calls)
        self.assertIn("network rm sample-network", calls)
        self.assertIn("image ls --no-trunc --quiet ghcr.io/bawthub/", calls)
        self.assertNotIn("prune", calls)
        self.assertNotIn("image rm -f", calls)
        for line in calls.splitlines():
            if line.startswith("image ls "):
                self.assertIn(" ghcr.io/bawthub/", line)
            elif " ls " in line or line.startswith("ps -aq "):
                self.assertRegex(
                    line,
                    r"label=(com\.docker\.compose\.project|com\.bawthub\.away-network)=sample( |$)"
                    r"|=llm-bawt-ops-worker --filter volume=sample-ops-receipts$",
                )

    def test_wipe_removes_what_it_set_up_on_the_host(self):
        self.assertEqual(self.run_install().returncode, 0)
        ssh = self.root / "home/.ssh"
        ssh.mkdir()
        keys = ssh / "authorized_keys"
        keys.write_text(
            "ssh-ed25519 AAAAmine me\necdsa-sha2-nistp384 AAAAbotsid_ecdsa bots\n"
            "ssh-ed25519 AAAAbotsid_ed25519 bots\n"
        )
        units = self.root / "home/.config/systemd/user"
        units.mkdir(parents=True)
        for tenant in ("sample", "other"):
            for kind in ("path", "service"):
                (units / f"bawthub-update-runner-{tenant}.{kind}").write_text("x\n")
            for kind in ("timer", "service"):
                (units / f"bawthub-backup-{tenant}.{kind}").write_text("x\n")
        backups = self.root / "home/bawthub-backups/sample"
        backups.mkdir(parents=True)
        for name in ("ollama", "llama-cpp"):
            for kind in ("socket", "service"):
                (units / f"bawthub-{name}-relay.{kind}").write_text("x\n")
        self._exe(self.bin / "systemctl", "#!/bin/sh\nexit 0\n")
        result = self.run_install(
            "uninstall", "--wipe", "--confirm", "sample", FAKE_BRIDGE_KEY="AAAAbots"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(keys.read_text(), "ssh-ed25519 AAAAmine me\n")
        self.assertEqual(
            sorted(p.name for p in units.iterdir()),
            [
                "bawthub-backup-other.service",
                "bawthub-backup-other.timer",
                "bawthub-update-runner-other.path",
                "bawthub-update-runner-other.service",
            ],
        )
        self.assertIn("Left on: the SSH server", result.stderr)
        self.assertTrue(backups.is_dir())
        self.assertIn(f"your backups in {backups}", result.stderr)

    # Encrypted backups stay after a full erase, but their keys don't (TASK-5096).
    WIPE = ("uninstall", "--wipe", "--confirm", "sample")
    CURRENT, KEPT = "a" * 64, "b" * 64

    def seal_backup(
        self, digest: str, *, where: str = "", install: str = "0123456789abcdef"
    ) -> Path:
        state = self.dir / "deploy/.backup"
        state.mkdir(exist_ok=True)
        (state / "id").write_text("0123456789abcdef")
        parent = Path(where) if where else self.root / "home/bawthub-backups/sample"
        folder = parent / f"2026-12-31_0330.{digest[:4]}{install[:2]}"
        folder.mkdir(parents=True)
        (folder / "backup.json").write_text(
            f'{{"schema":"bawthub.backup/v2","install":"{install}","key":"{digest}"}}\n'
        )
        return folder

    def keep_pair(self, digest: str) -> Path:
        keys = self.dir / "deploy/.backup/keys"
        keys.mkdir(parents=True, exist_ok=True)
        (keys / digest).write_text("BawtHub recovery v1\nsample-secret-line\n")
        return keys / digest

    def assert_nothing_erased(self):
        self.assertTrue(self.env_file.exists())
        calls = (self.root / "home/docker-calls").read_text()
        self.assertNotIn("volume rm", calls)
        self.assertNotIn("rm -f sample-container", calls)

    def test_wipe_warns_and_goes_on_when_the_backup_key_is_saved(self):
        self.assertEqual(self.run_install().returncode, 0)
        backup = self.seal_backup(self.CURRENT)
        result = self.run_install(*self.WIPE, FAKE_KEY_SAVED=self.CURRENT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("erases the recovery keys", result.stderr)
        self.assertIn("including those for copies made before", result.stderr)
        self.assertIn("bh backup key FILE", result.stderr)
        self.assertIn("open only with your recovery file", result.stderr)
        self.assertFalse(self.dir.exists())
        self.assertTrue(backup.is_dir())

    def test_unattended_wipe_refuses_to_lose_an_unsaved_backup_key(self):
        self.assertEqual(self.run_install().returncode, 0)
        self.seal_backup(self.CURRENT)
        # Never confirmed, and confirmed for keys that have since changed.
        for saved in ({}, {"FAKE_KEY_SAVED": self.KEPT}):
            with self.subTest(saved=saved):
                result = self.run_install(*self.WIPE, **saved)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("nothing was erased", result.stderr)
                self.assertIn("--lose-backup-keys", result.stderr)
                self.assertIn("bh backup key FILE", result.stderr)
                self.assert_nothing_erased()
        result = self.run_install(*self.WIPE, "--lose-backup-keys")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.dir.exists())

    def test_wipe_names_the_kept_key_of_a_copy_made_before_a_restore(self):
        """bh backup key saves only the keys in use now, not this older pair."""
        self.assertEqual(self.run_install().returncode, 0)
        backups = self.root / "home/bawthub-backups/sample"
        self.seal_backup(self.CURRENT)
        self.seal_backup(self.KEPT, where=str(backups / "before-restore"))
        kept = self.keep_pair(self.KEPT)
        result = self.run_install(*self.WIPE, FAKE_KEY_SAVED=self.CURRENT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(f"cp -p {kept.resolve()} FILE", result.stderr)
        self.assertNotIn("must be installed and running", result.stderr)
        self.assertNotIn("sample-secret-line", result.stdout + result.stderr)
        self.assert_nothing_erased()

    def test_wipe_finds_unsaved_keys_only_a_second_copy_needs(self):
        self.assertEqual(self.run_install().returncode, 0)
        nas = self.root / "my nas"
        self.seal_backup(self.CURRENT, where=str(nas))
        (self.dir / "deploy/.backup/config").write_text(
            f"FOLDER={self.root}/gone\nTO={nas}\n"
        )
        result = self.run_install(*self.WIPE)
        self.assertNotEqual(result.returncode, 0)
        self.assert_nothing_erased()

    def test_wipe_ignores_encrypted_backups_of_another_install(self):
        self.assertEqual(self.run_install().returncode, 0)
        self.seal_backup(self.CURRENT, install="fedcba9876543210")
        result = self.run_install(*self.WIPE)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("recovery keys", result.stderr)

    def test_finishing_a_cut_off_wipe_does_not_ask_about_keys_again(self):
        self.assertEqual(self.run_install().returncode, 0)
        self.seal_backup(self.CURRENT)
        cut_off = self.run_install(
            *self.WIPE, FAKE_KEY_SAVED=self.CURRENT, FAKE_STUCK_CONTAINER="1"
        )
        self.assertNotEqual(cut_off.returncode, 0)
        self.assertTrue(self.dir.exists())
        # The approval counts only once the volume is really gone.
        self.assertNotEqual(self.run_install(*self.WIPE).returncode, 0)
        result = self.run_install(*self.WIPE, FAKE_NO_VOLUME="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.dir.exists())

    def test_interactive_wipe_defaults_to_keeping_unsaved_keys(self):
        self.assertEqual(self.run_install().returncode, 0)
        self.seal_backup(self.CURRENT)
        start = [("Choose [1]:", "3"), ("Choice [1]:", "2")]
        question = "can never be opened again? [y/N]:"
        status, output = self.run_terminal([*start, (question, "")])
        self.assertNotEqual(status, 0, output)
        self.assertIn("Nothing was erased", output)
        self.assert_nothing_erased()
        status, output = self.run_terminal(
            [
                *start,
                (question, "y"),
                ("Type sample to erase this tenant:", "sample"),
            ]
        )
        self.assertEqual(status, 0, output)
        self.assertFalse(self.dir.exists())

    def test_wipe_rejects_custom_shared_secrets(self):
        self.assertEqual(self.run_install().returncode, 0)
        shared = self.root / "shared"
        shared.mkdir()
        result = self.run_install(
            "uninstall", "--wipe", "--confirm", "sample", FAKE_SECRETS=str(shared)
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("may be shared", result.stderr)
        self.assertTrue(shared.exists())
        self.assertTrue(self.dir.exists())

    def test_interactive_wipe_requires_typed_tenant_name(self):
        self.assertEqual(self.run_install().returncode, 0)
        status, output = self.run_terminal(
            [
                ("Choose [1]:", "3"),
                ("Choice [1]:", "2"),
                ("Type sample to erase this tenant:", "sample"),
            ]
        )
        self.assertEqual(status, 0, output)
        self.assertFalse(self.dir.exists())

    def test_uninstall_ignores_keys_typed_before_its_questions(self):
        """TASK-3857: a "2" typed early must not pick "Completely erase"."""
        self.assertEqual(self.run_install().returncode, 0)
        # "3" opens the uninstall; the rest is typed before it asks anything.
        status, output = self.run_terminal(
            [("Choose [1]:", "3\n2\nsample"), ("Choice [1]:", "")]
        )
        self.assertEqual(status, 0, output)
        self.assertNotIn("Type sample to erase", output)
        self.assertTrue(self.env_file.exists())
        self.assertEqual(self.bootstrap_calls(), ["up", "paths", "down"])

    SHARED_REF = "ghcr.io/example/shared@sha256:" + "b" * 64

    def second_install(self, name: str = "tenant") -> Path:
        """A second tenant in another usual location, pinning one shared image."""
        other = self.root / "home/.local/share/bawthub" / name
        shutil.copytree(self.dir, other, symlinks=True)
        env = other / "deploy/tenant.env"
        env.write_text(
            env.read_text().replace("TENANT_NAME=sample", "TENANT_NAME=other")
            + f"SHARED_IMAGE_REF={self.SHARED_REF}\n"
        )
        return other

    def test_uninstall_lists_every_install_and_erases_only_the_pick(self):
        self.assertEqual(self.run_install().returncode, 0)
        other = self.second_install()
        status, output = self.run_terminal(
            [
                ("Choose [1]:", "3"),
                ("Which one to uninstall [1-3]:", "2"),
                ("Choice [1]:", "2"),
                ("Type other to erase this tenant:", "other"),
            ],
            FAKE_RUNNING="1",
        )
        self.assertEqual(status, 0, output)
        self.assertIn("sample", output)
        self.assertIn(str(other), output)
        self.assertIn("running (1 containers)", output)
        self.assertFalse(other.exists())
        self.assertTrue(self.env_file.exists())

    def test_uninstall_picker_cancel_changes_nothing(self):
        self.assertEqual(self.run_install().returncode, 0)
        other = self.second_install()
        status, output = self.run_terminal(
            [("Choose [1]:", "3"), ("Which one to uninstall [1-3]:", "3")]
        )
        self.assertEqual(status, 0, output)
        self.assertTrue(other.exists())
        self.assertTrue(self.env_file.exists())
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_scripted_uninstall_of_missing_folder_names_the_installs(self):
        self.assertEqual(self.run_install().returncode, 0)
        other = self.second_install()
        result = self.run_install(
            "uninstall", BAWTHUB_DIR=str(self.root / "home/elsewhere")
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(f"other in {other}", result.stderr)
        self.assertIn(f"sample in {self.dir}", result.stderr)

    def wipe_with_images(self):
        in_use = "ghcr.io/example/running@sha256:" + "c" * 64
        result = self.run_install(
            "uninstall",
            "--wipe",
            "--confirm",
            "sample",
            FAKE_IMAGE_IDS="sha256:old sha256:shared sha256:inuse",
            FAKE_IMAGE_MAP=f"{self.SHARED_REF}=sha256:shared {in_use}=sha256:inuse",
            FAKE_IN_USE_REF=in_use,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return (self.root / "home/docker-calls").read_text().splitlines()

    def test_wipe_keeps_old_versions_and_shared_images_while_another_install_exists(
        self,
    ):
        self.assertEqual(self.run_install().returncode, 0)
        self.second_install()
        calls = self.wipe_with_images()
        self.assertNotIn("image rm sha256:old", calls)
        self.assertNotIn("image rm sha256:shared", calls)
        self.assertNotIn("image rm sha256:inuse", calls)
        self.assertFalse(self.dir.exists())

    def test_wipe_of_last_install_removes_old_versions_but_keeps_in_use(self):
        self.assertEqual(self.run_install().returncode, 0)
        calls = self.wipe_with_images()
        self.assertIn("image rm sha256:old", calls)
        self.assertNotIn("image rm sha256:inuse", calls)
        self.assertFalse(self.dir.exists())

    def test_wipe_keeps_another_install_at_the_state_dir_path(self):
        self.assertEqual(self.run_install().returncode, 0)
        other = self.second_install("sample")
        result = self.run_install("uninstall", "--wipe", "--confirm", "sample")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((other / "deploy/tenant.env").exists())
        self.assertFalse(self.dir.exists())

    def test_wipe_keeps_folder_while_containers_remain(self):
        self.assertEqual(self.run_install().returncode, 0)
        result = self.run_install(
            "uninstall", "--wipe", "--confirm", "sample", FAKE_STUCK_CONTAINER="1"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("still there", result.stderr)
        self.assertTrue(self.dir.exists())

    def test_wipe_removes_a_finished_host_job_that_holds_the_receipts(self):
        self.assertEqual(self.run_install().returncode, 0)
        result = self.run_install(
            "uninstall", "--wipe", "--confirm", "sample", FAKE_WORKER="job-worker"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.dir.exists())
        calls = (self.root / "home/docker-calls").read_text()
        self.assertLess(
            calls.index("rm -f job-worker"), calls.index("volume rm sample-volume")
        )

    def test_microphone_toggle_preserves_custom_image_pin(self):
        self.assertEqual(self.run_install().returncode, 0)
        custom = "ghcr.io/example/speech@sha256:" + "a" * 64
        lines = self.env_file.read_text().splitlines()
        self.env_file.write_text(
            "\n".join(
                f"CPU_STT_IMAGE_REF={custom}"
                if line.startswith("CPU_STT_IMAGE_REF=")
                else line
                for line in lines
            )
            + "\n"
        )
        for _ in range(2):
            result = self.run_install("configure", "--microphone", "off")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(f"\n#CPU_STT_IMAGE_REF={custom}\n", self.env_file.read_text())
            result = self.run_install("configure", "--microphone", "on")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(f"\nCPU_STT_IMAGE_REF={custom}\n", self.env_file.read_text())

    def test_insecure_setup_code_file_refused_without_leaking_code(self):
        result = self.run_install(FAKE_SETUP="1", FAKE_CODE_MODE="644")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("chmod 600", result.stderr)
        self.assertNotIn("sample-once-code", result.stdout + result.stderr)

    def test_legacy_code_shown_only_on_terminal(self):
        status, output = self.run_terminal([("Choose [1]:", "1")], FAKE_LEGACY="1")
        self.assertEqual(status, 0, output)
        self.assertIn("sample-legacy-code", output)
        for path in (self.root / "home/.local/state/bawthub").glob("*.log"):
            self.assertNotIn("sample-legacy-code", path.read_text())

    def test_full_ascii_header_for_wide_terminal(self):
        result = self.run_install(COLUMNS="80", NO_COLOR="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("| __ )", result.stdout)
        self.assertNotIn("\x1b[", result.stdout)

    def test_wipe_recovers_when_external_secret_dir_already_removed(self):
        self.assertEqual(self.run_install().returncode, 0)
        parent = self.root / "home/.config/bawthub"
        parent.mkdir(parents=True)
        missing = parent / "sample"
        result = self.run_install(
            "uninstall", "--wipe", "--confirm", "sample", FAKE_SECRETS=str(missing)
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.dir.exists())

    def test_wipe_refuses_other_tenant_using_same_checkout(self):
        self.assertEqual(self.run_install().returncode, 0)
        result = self.run_install(
            "uninstall", "--wipe", "--confirm", "sample", FAKE_SHARED_CHECKOUT="1"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Another tenant uses", result.stderr)
        self.assertTrue(self.dir.exists())
        self.assertNotIn("volume rm", (self.root / "home/docker-calls").read_text())

    def test_wipe_refuses_other_tenant_manifest_without_containers(self):
        self.assertEqual(self.run_install().returncode, 0)
        other = self.dir / "deploy/other.env"
        other.write_text("TENANT_NAME=other\n")
        result = self.run_install("uninstall", "--wipe", "--confirm", "sample")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Another tenant manifest", result.stderr)
        self.assertEqual(other.read_text(), "TENANT_NAME=other\n")

    def test_wipe_refuses_exported_whitespace_and_quoted_other_tenants(self):
        self.assertEqual(self.run_install().returncode, 0)
        other = self.dir / "deploy/other.env"
        for declaration in (
            "export TENANT_NAME=other\n",
            " \texport TENANT_NAME='other' # another installation\n",
            '  TENANT_NAME="other"\n',
        ):
            with self.subTest(declaration=declaration):
                other.write_text(declaration)
                result = self.run_install("uninstall", "--wipe", "--confirm", "sample")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Another tenant manifest", result.stderr)
                self.assertEqual(other.read_text(), declaration)
                calls = (self.root / "home/docker-calls").read_text()
                self.assertNotIn("rm -f sample-container", calls)
                self.assertNotIn("volume rm", calls)

    def test_wipe_refuses_unidentifiable_manifest_without_sourcing(self):
        self.assertEqual(self.run_install().returncode, 0)
        other = self.dir / "deploy/other.env"
        sentinel = self.root / "must-not-execute"
        for declaration in (
            "# missing tenant identity\n",
            f"TENANT_NAME=$(touch '{sentinel}')\n",
            "export TENANT_NAME=$OTHER_TENANT\n",
        ):
            with self.subTest(declaration=declaration):
                other.write_text(declaration)
                result = self.run_install("uninstall", "--wipe", "--confirm", "sample")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("cannot be identified safely", result.stderr)
                self.assertTrue(self.dir.exists())
                self.assertFalse(sentinel.exists())
                self.assertNotIn(
                    "volume rm", (self.root / "home/docker-calls").read_text()
                )

    def test_wipe_excludes_only_own_backups_and_shipped_example(self):
        self.assertEqual(self.run_install().returncode, 0)
        self.env_file.with_name("tenant.env.before-settings").write_text(
            "TENANT_NAME=old\n"
        )
        self.env_file.with_name("tenant.env.install-123").write_text(
            "unfinished copy\n"
        )
        other = self.dir / "deploy/other.env.example"
        other.write_text("# not the shipped example; unknown identity\n")
        refused = self.run_install("uninstall", "--wipe", "--confirm", "sample")
        self.assertNotEqual(refused.returncode, 0)
        self.assertTrue(other.exists())
        other.unlink()
        accepted = self.run_install("uninstall", "--wipe", "--confirm", "sample")
        self.assertEqual(accepted.returncode, 0, accepted.stderr)
        self.assertFalse(self.dir.exists())

    # ── Release update (existing install, newer published pins) ──────────

    def pin(self, key: str, text: str | None = None) -> str | None:
        text = self.env_file.read_text() if text is None else text
        for line in reversed(text.splitlines()):
            if line.startswith(f"{key}="):
                return line.split("=", 1)[1]
        return None

    def next_commit_env(self) -> dict[str, str]:
        """Each release is committed a minute after the one before it."""
        self.commits = getattr(self, "commits", 0) + 1
        when = f"@{int(time.time()) + 60 * self.commits} +0000"
        return {**os.environ, "GIT_COMMITTER_DATE": when}

    def publish_release(
        self,
        char: str,
        *,
        keys: tuple[str, ...] = ("APP", "VOICE_BACKEND", "CPU_STT", "POCKET"),
    ) -> dict[str, str | None]:
        """Commit a newer example whose listed pins get new digests."""
        example = self.src / "deploy/tenant.env.example"
        lines = []
        for line in example.read_text().splitlines():
            key = line.split("=", 1)[0]
            short = re.sub(r"_IMAGE(_REF)?$", "", key)
            if key.endswith(("_IMAGE_REF", "_IMAGE")) and short in keys:
                line = f"{key}={line.split('=', 1)[1].split('@')[0]}@sha256:{char * 64}"
            lines.append(line)
        example.write_text("\n".join(lines) + "\n")
        subprocess.run(
            [
                "git",
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@example.com",
                "-C",
                str(self.src),
                "commit",
                "-qam",
                f"release {char}",
            ],
            env=self.next_commit_env(),
            check=True,
        )
        text = example.read_text()
        return {
            k: self.pin(f"{k}_IMAGE_REF", text) or self.pin(f"{k}_IMAGE", text)
            for k in keys
        }

    def existing_install(self):
        """Release 1 install with mic off and one custom pin, like a real tenant."""
        self.assertEqual(self.run_install().returncode, 0)
        self.assertEqual(
            self.run_install("configure", "--microphone", "off").returncode, 0
        )
        custom = "ghcr.io/example/pocket-tts@sha256:" + "c" * 64
        text = self.env_file.read_text().replace(
            f"POCKET_IMAGE_REF={self.pin('POCKET_IMAGE_REF')}",
            f"POCKET_IMAGE_REF={custom}",
        )
        self.env_file.write_text(text)
        (self.root / "home/bootstrap-calls").unlink()
        return custom

    def test_update_moves_only_published_pins_and_keeps_mic_off(self):
        custom = self.existing_install()
        before = self.env_file.read_text()
        new = self.publish_release("d")
        result = self.run_install("update")
        self.assertEqual(result.returncode, 0, result.stderr)
        after = self.env_file.read_text()
        self.assertEqual(self.pin("APP_IMAGE_REF"), new["APP"])
        self.assertEqual(self.pin("VOICE_BACKEND_IMAGE_REF"), new["VOICE_BACKEND"])
        self.assertEqual(self.pin("POCKET_IMAGE_REF"), custom)
        # Mic stays off, but its saved pin follows the release for a later opt-in.
        self.assertIsNone(self.pin("CPU_STT_IMAGE_REF"))
        self.assertIn(f"\n#CPU_STT_IMAGE_REF={new['CPU_STT']}\n", after)
        plan = (self.root / "home/update-plan").read_text().split()
        self.assertEqual(plan[0::3], ["APP_IMAGE_REF", "VOICE_BACKEND_IMAGE_REF"])
        self.assertEqual(self.bootstrap_calls()[0].split()[:2], ["update", "--pins"])
        self.assertIn("custom images: pocket", result.stderr)
        self.assertIn("turned-off parts off: cpu stt", result.stderr)
        # Every other line, secrets and settings included, is unchanged.
        changed = {
            line.split("=", 1)[0]
            for line in set(before.splitlines()) ^ set(after.splitlines())
        }
        self.assertEqual(
            changed, {"APP_IMAGE_REF", "VOICE_BACKEND_IMAGE_REF", "#CPU_STT_IMAGE_REF"}
        )
        # A second run is a no-op repair.
        again = self.run_install("update")
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn("up to date", again.stderr)
        self.assertEqual(self.bootstrap_calls()[-1], "up")
        self.assertEqual(self.env_file.read_text(), after)

    def test_update_leaves_images_and_disk_space_to_bootstrap(self):
        self.existing_install()
        before = self.env_file.read_text()
        example = self.dir / "deploy/tenant.env.example"
        installed_example = example.read_text()
        self.publish_release("d")
        short = self.run_install("update", FAKE_UPDATE_REFUSED="update: needs 15 GB")
        self.assertNotEqual(short.returncode, 0)
        self.assertIn(
            "refused before anything changed. update: needs 15 GB", short.stderr
        )
        self.assertEqual(self.env_file.read_text(), before)
        # The current release's own files are back beside its pins.
        self.assertEqual(example.read_text(), installed_example)
        roomy = self.run_install("update")
        self.assertEqual(roomy.returncode, 0, roomy.stderr)
        self.assertEqual((self.root / "home/update-prune").read_text(), "1\n")
        calls = (self.root / "home/docker-calls").read_text()
        self.assertNotIn("image rm", calls)

    def test_old_manifest_from_an_earlier_release_is_recognised(self):
        # Installed two releases ago: its pins only appear in example history.
        self.existing_install()
        self.publish_release("d")
        new = self.publish_release("e")
        result = self.run_install("update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.pin("APP_IMAGE_REF"), new["APP"])

    def test_interactive_existing_install_offers_update_and_decline_keeps_pins(self):
        self.existing_install()
        before = self.env_file.read_text()
        self.publish_release("d")
        status, output = self.run_terminal(
            [("Choose [1]:", "1"), ("Update now? [Y/n]:", "n")]
        )
        self.assertEqual(status, 0, output)
        self.assertIn("1) Install it again", output)
        self.assertIn("Stays off: cpu stt", output)
        self.assertEqual(self.bootstrap_calls(), ["up"])
        self.assertEqual(self.env_file.read_text(), before)

    def test_interactive_accept_updates(self):
        self.existing_install()
        new = self.publish_release("d")
        status, output = self.run_terminal(
            [("Choose [1]:", "1"), ("Update now? [Y/n]:", "")]
        )
        self.assertEqual(status, 0, output)
        self.assertEqual(self.pin("APP_IMAGE_REF"), new["APP"])
        self.assertIn("BawtHub is ready", output)

    def test_noninteractive_install_reports_update_without_applying(self):
        self.existing_install()
        before = self.env_file.read_text()
        self.publish_release("d")
        result = self.run_install("install")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("run this installer with: update", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_update_failure_reports_recovered_previous_version(self):
        self.existing_install()
        self.publish_release("d")
        recovered = self.run_install("update", FAKE_UPDATE_RC="3")
        self.assertEqual(recovered.returncode, 3, recovered.stderr)
        self.assertIn("went back to the version you had", recovered.stderr)
        self.assertIn("previous version is running", recovered.stderr)
        self.assertIn("http://localhost:3000", recovered.stdout)
        failed = self.run_install("update", FAKE_UPDATE_RC="4")
        self.assertEqual(failed.returncode, 1)
        self.assertIn("did not come back healthy", failed.stderr)
        refused = self.run_install("update", FAKE_UPDATE_RC="1")
        self.assertEqual(refused.returncode, 1)
        self.assertIn("refused before anything changed", refused.stderr)
        self.assertNotIn("did not come back healthy", refused.stderr)

    def test_failed_update_starts_previous_pins_with_the_previous_clone(self):
        # TASK-2917: old images must not start with the new release's compose.
        self.existing_install()
        old_head = self.git_head(self.dir)
        (self.src / "deploy/only-in-new.txt").write_text("new\n")
        self.commit_src("a file only the new release has")
        self.publish_release("d")
        result = self.run_install("update", FAKE_UPDATE_RC="5")
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("going back to the version you had", result.stderr)
        self.assertIn("previous version is running", result.stderr)
        self.assertEqual(self.git_head(self.dir), old_head)
        self.assertFalse((self.dir / "deploy/only-in-new.txt").exists())
        self.assertEqual(self.bootstrap_calls()[-1], "up")
        ran = (self.root / "home/bootstrap-release").read_text().split()
        self.assertEqual(ran[-1], old_head)

    # ── An update that is not applied leaves the release you had ─────────

    def two_releases(self) -> tuple[Path, Path]:
        """Release one installed from a bundle; a newer one ready to apply."""
        (self.src / "deploy/compose-marker.txt").write_text("release one\n")
        self.commit_src("release one")
        one = self.make_bundle("b1")
        self.assertEqual(self.run_bundle(one).returncode, 0)
        (self.src / "deploy/compose-marker.txt").write_text("release two\n")
        (self.src / "deploy/added-later").mkdir()
        (self.src / "deploy/added-later/new.txt").write_text("only in two\n")
        self.commit_src("release two files")
        self.publish_release("d")
        return one, self.make_bundle("b2")

    def assert_release_one(self, recovering: bool = False) -> None:
        marker = self.dir / "deploy/compose-marker.txt"
        self.assertEqual(marker.read_text(), "release one\n")
        self.assertFalse((self.dir / "deploy/added-later").exists())
        # The way back is kept only while the release still has to be started.
        self.assertEqual((self.dir / ".bawthub-swap").exists(), recovering)
        check = subprocess.run(
            ["sha256sum", "-c", "--quiet", ".bawthub-source"],
            cwd=self.dir,
            capture_output=True,
            text=True,
        )
        self.assertEqual(check.returncode, 0, check.stdout)

    def test_a_newer_release_that_is_not_applied_leaves_the_files_alone(self):
        _, two = self.two_releases()
        before = self.env_file.read_text()
        plain = self.run_bundle(two, "install")
        self.assertEqual(plain.returncode, 0, plain.stderr)
        self.assertIn("run this installer with: update", plain.stderr)
        self.assert_release_one()
        refused = self.run_bundle(two, "update", FAKE_UPDATE_RC="1")
        self.assertEqual(refused.returncode, 1)
        self.assertIn("refused before anything changed", refused.stderr)
        self.assert_release_one()
        self.assertEqual(self.env_file.read_text(), before)
        applied = self.run_bundle(two, "update")
        self.assertEqual(applied.returncode, 0, applied.stderr)
        self.assertTrue((self.dir / "deploy/added-later/new.txt").exists())
        self.assertFalse((self.dir / ".bawthub-swap").exists())

    def test_a_declined_update_leaves_the_clone_on_its_release(self):
        self.existing_install()
        old_head = self.git_head(self.dir)
        self.publish_release("d")
        result = self.run_install("install")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.git_head(self.dir), old_head)
        refused = self.run_install("update", FAKE_UPDATE_RC="1")
        self.assertEqual(refused.returncode, 1)
        self.assertEqual(self.git_head(self.dir), old_head)

    def test_an_update_that_cannot_unpack_puts_the_files_back(self):
        _, two = self.two_releases()
        real_tar = shutil.which("tar")
        self._exe(
            self.bin / "tar",
            f'#!/bin/sh\nif [ "$1" = -xf ] && [ "$4" = "{self.dir}" ] && '
            f'[ "$2" = "{two}/source.tar" ]; then\n'
            f'  echo half > "{self.dir}/deploy/compose-marker.txt"\n'
            "  echo 'No space left on device' >&2; exit 2\nfi\n"
            f'exec {real_tar} "$@"\n',
        )
        failed = self.run_bundle(two, "update")
        self.assertEqual(failed.returncode, 1, failed.stderr)
        self.assertIn("Could not unpack the release", failed.stderr)
        self.assert_release_one()

    def test_an_update_cut_off_midway_is_undone_by_the_next_run(self):
        # A power cut: no exit handler ran and the files are mixed.
        _, two = self.two_releases()
        real_tar = shutil.which("tar")
        cut_off = (
            f'#!/bin/sh\nif [ "$1" = -xf ] && [ "$4" = "{self.dir}" ] && '
            f'[ "$2" = "{two}/source.tar" ]; then\n'
            f'  echo half > "{self.dir}/deploy/compose-marker.txt"\n'
            f'  mkdir -p "{self.dir}/deploy/added-later"\n'
            f'  echo half > "{self.dir}/deploy/added-later/new.txt"\n'
            '  kill -9 "$PPID"; exit 1\nfi\n'
            f'exec {real_tar} "$@"\n'
        )
        self._exe(self.bin / "tar", cut_off)
        killed = self.run_bundle(two, "update")
        self.assertEqual(killed.returncode, -9, killed.stderr)
        self.assertTrue((self.dir / ".bawthub-swap").exists())
        (self.bin / "tar").unlink()
        # Changing a setting must not run on mixed files either.
        settings = self.run_install("configure", "--microphone", "off")
        self.assertEqual(settings.returncode, 0, settings.stderr)
        self.assertIn("earlier update was interrupted", settings.stderr)
        self.assert_release_one()
        self._exe(self.bin / "tar", cut_off)
        self.run_bundle(two, "update")
        (self.bin / "tar").unlink()
        again = self.run_bundle(two, "update")
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertTrue((self.dir / "deploy/added-later/new.txt").exists())

    def test_an_update_cut_off_while_starting_can_still_go_back(self):
        # The pins had moved, but the new release was never seen running.
        _, two = self.two_releases()
        before = self.env_file.read_text()
        killed = self.run_bundle(two, "update", FAKE_UPDATE_CUT_OFF="1")
        self.assertEqual(killed.returncode, -9, killed.stderr)
        self.assertNotEqual(self.env_file.read_text(), before)
        failed = self.run_bundle(two, "update", FAKE_UPDATE_RC="5")
        self.assertEqual(failed.returncode, 3, failed.stderr)
        self.assertIn("earlier update was interrupted", failed.stderr)
        self.assertIn("previous version is running", failed.stderr)
        self.assert_release_one()
        self.assertEqual(self.env_file.read_text(), before)
        applied = self.run_bundle(two, "update")
        self.assertEqual(applied.returncode, 0, applied.stderr)
        self.assertTrue((self.dir / "deploy/added-later/new.txt").exists())

    def test_a_cut_off_update_starts_the_previous_release_before_downloading(self):
        # Some services may already be the new release's, and the retry may
        # fail before it starts anything.
        _, two = self.two_releases()
        self.run_bundle(two, "update", FAKE_UPDATE_CUT_OFF="1")
        calls = len(self.bootstrap_calls())
        with (two / "source.tar").open("ab") as source:
            source.write(b"damaged")
        failed = self.run_bundle(two, "update")
        self.assertEqual(failed.returncode, 1, failed.stderr)
        self.assertIn("Starting the version you had", failed.stderr)
        self.assertEqual(self.bootstrap_calls()[calls:], ["up"])
        self.assert_release_one()

    def test_an_update_that_stops_unexpectedly_is_finished_by_the_next_run(self):
        _, two = self.two_releases()
        before = self.env_file.read_text()
        stopped = self.run_bundle(two, "update", FAKE_UPDATE_RC="7")
        self.assertEqual(stopped.returncode, 1, stopped.stderr)
        self.assertIn("start the version you had", stopped.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        # Still recorded: what is running was never put right.
        self.assertTrue((self.dir / ".bawthub-swap/applying").exists())
        calls = len(self.bootstrap_calls())
        # The previous release does not start: stop there, and try it again on
        # every run until it does.
        for _ in range(2):
            stuck = self.run_bundle(two, "update", FAKE_BAD_PORT="3000")
            self.assertEqual(stuck.returncode, 1, stuck.stderr)
            self.assertIn("The version you had did not start", stuck.stderr)
            self.assertTrue((self.dir / ".bawthub-swap/applying").exists())
            self.assert_release_one(recovering=True)
        applied = self.run_bundle(two, "update")
        self.assertEqual(applied.returncode, 0, applied.stderr)
        ran = [call.split()[0] for call in self.bootstrap_calls()[calls:]]
        self.assertEqual(ran, ["up", "up", "up", "update"])
        self.assertFalse((self.dir / ".bawthub-swap").exists())

    def test_a_cut_off_update_that_runs_after_all_is_kept(self):
        _, two = self.two_releases()
        before = self.env_file.read_text()
        self.run_bundle(two, "update", FAKE_UPDATE_CUT_OFF="1")
        updated = self.pin("APP_IMAGE_REF")
        self.assertNotEqual(updated, self.pin("APP_IMAGE_REF", before))
        calls = len(self.bootstrap_calls())
        # Someone ran bootstrap by hand and the new version works.
        changed = self.run_install(
            "configure", "--microphone", "off", FAKE_RUNS_PINS="1"
        )
        self.assertEqual(changed.returncode, 0, changed.stderr)
        self.assertIn("keeping it", changed.stderr)
        self.assertNotIn("Starting the version you had", changed.stderr)
        self.assertEqual(self.pin("APP_IMAGE_REF"), updated)
        self.assertTrue((self.dir / "deploy/added-later/new.txt").exists())
        self.assertFalse((self.dir / ".bawthub-swap").exists())
        self.assertEqual(self.bootstrap_calls()[calls], "verify")

    def test_a_failed_way_back_names_the_first_copy_of_the_databases(self):
        # Releases before v0.1.222 refuse a database a newer one changed.
        _, two = self.two_releases()
        copies = self.dir / "deploy/.update/databases/sample"
        stuck = {"FAKE_UPDATE_RC": "5", "FAKE_BAD_PORT": "3000"}
        failed = self.run_bundle(
            two, "update", FAKE_DB_COPY="20260101T000000Z", **stuck
        )
        self.assertEqual(failed.returncode, 1, failed.stderr)
        self.assertIn(str(copies / "20260101T000000Z"), failed.stderr)
        self.assertIn("#put-back-a-copy-of-the-databases", failed.stderr)
        again = self.run_install("install", FAKE_BAD_PORT="3000")
        self.assertIn(str(copies / "20260101T000000Z"), again.stderr)
        # Trying the update again copies data the first try may have changed.
        shutil.rmtree(self.dir / ".bawthub-swap")
        again = self.run_bundle(two, "update", FAKE_DB_COPY="20260102T000000Z", **stuck)
        self.assertIn(str(copies / "20260101T000000Z"), again.stderr)
        self.assertNotIn("update, in " + str(copies / "20260102"), again.stderr)
        shutil.rmtree(self.dir / ".bawthub-swap")
        # Cut off this time, and the way back still fails.
        self.run_bundle(
            two, "update", FAKE_DB_COPY="20260103T000000Z", FAKE_UPDATE_CUT_OFF="1"
        )
        again = self.run_install("install", FAKE_BAD_PORT="3000")
        self.assertIn(str(copies / "20260101T000000Z"), again.stderr)
        # An older release's bootstrap leaves the record to the installer.
        back = self.run_install("install")
        self.assertIn("Starting the version you had", back.stderr)
        self.assertFalse((copies / "first-copy").exists())

    def test_the_update_that_limits_names_says_so_once(self):
        example = self.src / "deploy/tenant.env.example"
        full = example.read_text()
        example.write_text(full.replace("BAWTHUB_ALLOWED_ORIGINS", "ELSEWHERE"))
        self.commit_src("a release from before the setting")
        self.existing_install()
        self.env_file.write_text(self.env_file.read_text() + "ACCESS=trusted-lan\n")
        example.write_text(full)
        self.publish_release("d")
        first = self.run_install("update")
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertIn("BAWTHUB_ALLOWED_ORIGINS=http://NAME:PORT", first.stderr)
        self.publish_release("e")
        second = self.run_install("update")
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertNotIn("BAWTHUB_ALLOWED_ORIGINS", second.stderr)

    def test_a_failed_way_back_is_tried_again_and_can_be_skipped(self):
        _, two = self.two_releases()
        failed = self.run_bundle(
            two, "update", FAKE_UPDATE_RC="5", FAKE_BAD_PORT="3000"
        )
        self.assertEqual(failed.returncode, 1, failed.stderr)
        self.assertIn("did not come back healthy", failed.stderr)
        self.assertTrue((self.dir / ".bawthub-swap/applying").exists())
        self.assert_release_one(recovering=True)
        # The way out the installer names when that release never starts again.
        shutil.rmtree(self.dir / ".bawthub-swap")
        applied = self.run_bundle(two, "update")
        self.assertEqual(applied.returncode, 0, applied.stderr)
        self.assertTrue((self.dir / "deploy/added-later/new.txt").exists())

    def test_uninstall_after_a_cut_off_update_starts_nothing(self):
        _, two = self.two_releases()
        self.run_bundle(two, "update", FAKE_UPDATE_CUT_OFF="1")
        calls = len(self.bootstrap_calls())
        removed = self.run_install("uninstall")
        self.assertEqual(removed.returncode, 0, removed.stderr)
        self.assertNotIn("up", self.bootstrap_calls()[calls:])
        self.assertFalse((self.dir / ".bawthub-swap").exists())

    def test_going_back_keeps_settings_changed_since(self):
        _, two = self.two_releases()
        before = self.env_file.read_text()
        self.run_bundle(two, "update", FAKE_UPDATE_CUT_OFF="1")
        with self.env_file.open("a") as env:
            env.write("SAMPLE_SETTING=kept\nEXTRA_IMAGE_REF=example/new:1\n")
        self.assertEqual(
            self.run_install("configure", "--microphone", "on").returncode, 0
        )
        self.assert_release_one()
        self.assertEqual(self.pin("SAMPLE_SETTING"), "kept")
        self.assertIsNone(self.pin("EXTRA_IMAGE_REF"))
        self.assertEqual(self.pin("APP_IMAGE_REF"), self.pin("APP_IMAGE_REF", before))

    def test_a_first_install_cut_off_while_unpacking_can_be_retried(self):
        bundle = self.make_bundle("b1")
        real_tar = shutil.which("tar")
        self._exe(
            self.bin / "tar",
            f'#!/bin/sh\nif [ "$1" = -xf ] && [ "$4" = "{self.dir}" ]; then\n'
            f'  mkdir -p "{self.dir}/deploy"; echo x > "{self.dir}/deploy/install.sh"\n'
            f'  kill -9 "$PPID"; exit 1\nfi\nexec {real_tar} "$@"\n',
        )
        self.assertEqual(self.run_bundle(bundle).returncode, -9)
        (self.bin / "tar").unlink()
        retried = self.run_bundle(bundle)
        self.assertEqual(retried.returncode, 0, retried.stderr)

    def test_an_older_bundle_is_refused_unless_asked_for(self):
        one, two = self.two_releases()
        self.assertEqual(self.run_bundle(two, "update").returncode, 0)
        newer = self.env_file.read_text()
        for action in ("install", "update"):
            older = self.run_bundle(one, action)
            self.assertEqual(older.returncode, 1)
            self.assertIn("older BawtHub release", older.stderr)
            self.assertIn("--allow-older", older.stderr)
        self.assertTrue((self.dir / "deploy/added-later/new.txt").exists())
        self.assertEqual(self.env_file.read_text(), newer)
        # Asked for: the images go back together with the files.
        back = self.run_bundle(one, "update", "--allow-older")
        self.assertEqual(back.returncode, 0, back.stderr)
        self.assertNotEqual(self.env_file.read_text(), newer)
        self.assert_release_one()

    def test_local_edits_in_a_clone_are_kept_and_stop_the_update(self):
        self.existing_install()
        example = self.dir / "deploy/tenant.env.example"
        example.write_text(example.read_text() + "# mine\n")
        self.publish_release("d")
        result = self.run_install("update")
        self.assertEqual(result.returncode, 1)
        self.assertIn("has local changes or commits", result.stderr)
        self.assertTrue(example.read_text().endswith("# mine\n"))

    def test_a_download_token_never_reaches_a_command_line(self):
        real_git = shutil.which("git")
        self._exe(
            self.bin / "git",
            f'#!/bin/sh\necho "$*" >> "$HOME/git-calls"\n'
            f'for a; do case "$a" in include.path=*) cat "${{a#include.path=}}" >> "$HOME/git-login" ;; esac; done\n'
            f'exec {real_git} "$@"\n',
        )
        result = self.run_install(GH_TOKEN="sample-token")
        self.assertEqual(result.returncode, 0, result.stderr)
        encoded = base64.b64encode(b"x-access-token:sample-token").decode()
        calls = (self.root / "home/git-calls").read_text()
        self.assertNotIn(encoded, calls)
        self.assertIn(encoded, (self.root / "home/git-login").read_text())

    def test_settings_that_do_not_start_are_put_back(self):
        self.assertEqual(self.run_install().returncode, 0)
        before = self.env_file.read_text()
        result = self.run_install(
            "configure", "--voice", "pocket", "--port", "3111", FAKE_BAD_PORT="3111"
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("previous settings are back and running", result.stderr)
        self.assertIn("port 3111 is taken", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        self.assertEqual(self.bootstrap_calls()[-2:], ["up", "up"])

    def test_a_repaired_first_install_is_no_longer_resumed(self):
        failed = self.run_install("install", "--core-only", FAKE_BOOTSTRAP_FAIL="1")
        self.assertNotEqual(failed.returncode, 0)
        pending = self.dir / "deploy/.first-install-pending"
        self.assertTrue(pending.exists())
        self.assertEqual(self.run_install("configure", "--port", "3111").returncode, 0)
        self.assertFalse(pending.exists())
        repaired = self.env_file.read_text()
        again = self.run_install("install", "--core-only")
        self.assertEqual(again.returncode, 1)
        self.assertIn("--core-only is for a first install", again.stderr)
        self.assertEqual(self.env_file.read_text(), repaired)

    def git_head(self, path: Path) -> str:
        return subprocess.run(
            ["git", "-C", str(path), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()

    def test_export_prefixed_custom_pin_is_never_planned_over(self):
        self.existing_install()
        custom = "ghcr.io/example/app@sha256:" + "f" * 64
        text = self.env_file.read_text().replace(
            f"APP_IMAGE_REF={self.pin('APP_IMAGE_REF')}",
            f"export APP_IMAGE_REF={custom}",
        )
        self.env_file.write_text(text)
        self.publish_release("d")
        result = self.run_install("update")
        self.assertEqual(result.returncode, 1)
        self.assertIn("plain KEY=value", result.stderr)
        self.assertEqual(self.env_file.read_text(), text)
        self.assertEqual(self.bootstrap_calls(), [])
        repair = self.run_install("install")
        self.assertEqual(repair.returncode, 0, repair.stderr)
        self.assertIn("cannot update automatically", repair.stderr)
        self.assertEqual(self.env_file.read_text(), text)
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_plain_install_leaves_saved_disabled_pin_alone(self):
        self.existing_install()
        new = self.publish_release("d", keys=("CPU_STT",))
        before = self.env_file.read_text()
        result = self.run_install("install")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("up to date", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        explicit = self.run_install("update")
        self.assertEqual(explicit.returncode, 0, explicit.stderr)
        self.assertIn(
            f"\n#CPU_STT_IMAGE_REF={new['CPU_STT']}\n", self.env_file.read_text()
        )
        self.assertEqual(self.bootstrap_calls(), ["up", "up"])

    def test_update_adds_missing_required_pin_but_not_microphone(self):
        self.assertEqual(self.run_install().returncode, 0)
        text = (
            "\n".join(
                line
                for line in self.env_file.read_text().splitlines()
                if not line.startswith(("OPS_WORKER_IMAGE_REF=", "CPU_STT_IMAGE_REF="))
            )
            + "\n"
        )
        self.env_file.write_text(text)
        result = self.run_install("update")
        self.assertEqual(result.returncode, 0, result.stderr)
        plan = (self.root / "home/update-plan").read_text().split()
        self.assertEqual(plan[0:2], ["OPS_WORKER_IMAGE_REF", "-"])
        self.assertIsNone(self.pin("CPU_STT_IMAGE_REF"))
        self.assertNotIn("CPU_STT", " ".join(plan))

    def test_update_moves_the_embed_pin_and_never_adds_it(self):
        # TASK-3134: EMBED_IMAGE is an image pin without the _IMAGE_REF suffix.
        self.assertEqual(self.run_install().returncode, 0)
        new = self.publish_release("d", keys=("APP", "EMBED"))
        result = self.run_install("update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.pin("EMBED_IMAGE"), new["EMBED"])
        plan = (self.root / "home/update-plan").read_text().split()
        self.assertEqual(plan[0::3], ["APP_IMAGE_REF", "EMBED_IMAGE"])
        self.assertIn("embed", result.stderr)
        # A manifest without the embed line stays without embeddings.
        text = "".join(
            line
            for line in self.env_file.read_text().splitlines(keepends=True)
            if not line.startswith("EMBED_IMAGE=")
        )
        self.env_file.write_text(text)
        self.publish_release("e", keys=("APP", "EMBED"))
        result = self.run_install("update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIsNone(self.pin("EMBED_IMAGE"))
        plan = (self.root / "home/update-plan").read_text().split()
        self.assertEqual(plan[0::3], ["APP_IMAGE_REF"])

    # ── Release bundle (no GitHub or registry login) ─────────────────────

    def make_bundle(self, name: str, **extra: str) -> Path:
        out = self.root / name
        (self.root / "home").mkdir(exist_ok=True)
        result = subprocess.run(
            [BASH, str(self.src / "deploy/make-release-bundle.sh"), "--out", str(out)],
            env=self.install_env(**extra),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return out

    def run_bundle(self, bundle: Path, *args: str, **extra: str):
        # No repository is reachable: the bundle must be enough.
        extra.setdefault("BAWTHUB_REPO", str(self.root / "no-such-repo"))
        return subprocess.run(
            [BASH, str(bundle / "install.sh"), *args],
            env=self.install_env(**extra),
            capture_output=True,
            start_new_session=True,
            text=True,
            timeout=60,
        )

    def commit_src(self, message: str) -> None:
        git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.com"]
        subprocess.run(git + ["-C", str(self.src), "add", "-A"], check=True)
        subprocess.run(
            git + ["-C", str(self.src), "commit", "-qm", message],
            env=self.next_commit_env(),
            check=True,
        )

    def test_bundle_builder_copies_every_published_image_by_digest(self):
        bundle = self.make_bundle("bundle")
        names = sorted(p.name for p in bundle.iterdir())
        self.assertEqual(
            names,
            [
                "SHA256SUMS",
                "install.sh",
                "published-pins",
                "registry",
                "release.txt",
                "source.tar",
            ],
        )
        head = subprocess.run(
            ["git", "-C", str(self.src), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
        self.assertEqual(
            (bundle / "release.txt").read_text(), f"SOURCE_COMMIT={head}\n"
        )
        example = (self.src / "deploy/tenant.env.example").read_text()
        copies = [
            line.split()[1]
            for line in (self.root / "home/crane-calls").read_text().splitlines()
            if line.startswith("copy ")
        ]
        # Commented pins (the microphone) and EMBED_IMAGE ship too.
        self.assertRegex(" ".join(copies), r"ghcr\.io/bawthub/(public-)?embed@")
        self.assertEqual(
            len(copies),
            len(set(re.findall(r"ghcr\.io/bawthub/[^@\s]+@sha256:\w{64}", example))),
        )
        self.assertIn(
            f"APP_IMAGE_REF={self.pin('APP_IMAGE_REF', example)}",
            (bundle / "published-pins").read_text(),
        )
        check = subprocess.run(
            ["sha256sum", "-c", "SHA256SUMS"],
            cwd=bundle,
            capture_output=True,
            text=True,
        )
        self.assertEqual(check.returncode, 0, check.stdout)
        calls = (self.root / "home/docker-calls").read_text()
        self.assertIn("rm -f bawthub-bundle-build-", calls)
        # The login-free scratch registry is never published on the host:
        # it listens on its own loopback and crane joins its namespace.
        registry = [c for c in calls.splitlines() if c.startswith("run -d --name")]
        self.assertEqual(len(registry), 1)
        self.assertNotIn(" -p ", registry[0])
        self.assertIn("REGISTRY_HTTP_ADDR=127.0.0.1:5000", registry[0])
        cranes = [c for c in calls.splitlines() if c.startswith("run --rm")]
        self.assertTrue(cranes)
        caller = f"--user {os.getuid()}:{os.getgid()}"
        self.assertIn(caller, registry[0])
        for c in cranes:
            self.assertIn("--network container:bawthub-bundle-build-", c)
            self.assertIn("localhost:5000/bawthub/", c)
            # As the caller, so crane can read the caller's private login file.
            self.assertIn(caller, c)
        self.assertNotIn("port bawthub-bundle-build-", calls)

    def test_bundle_builder_under_rootless_docker_runs_crane_as_container_root(self):
        self.make_bundle("bundle", FAKE_ROOTLESS="1")
        calls = (self.root / "home/docker-calls").read_text().splitlines()
        registry = [c for c in calls if c.startswith("run -d --name")]
        self.assertEqual(len(registry), 1)
        self.assertNotIn("--user", registry[0])
        cranes = [c for c in calls if c.startswith("run --rm")]
        self.assertTrue(cranes)
        for c in cranes:
            # Rootless container root is the calling account on the host.
            self.assertIn("--user 0:0", c)

    def test_bundle_builder_from_a_loopback_mirror_uses_a_host_crane(self):
        out = self.root / "mirror-bundle"
        result = self.bundle_tool(
            "--source-prefix", "127.0.0.1:5999/fixtures", "--out", str(out)
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(
            all(c.startswith("127.0.0.1:5999/fixtures/") for c in self.copied())
        )
        calls = (self.root / "home/docker-calls").read_text()
        self.assertIn("-p 127.0.0.1::5000", calls)
        self.assertNotIn("run --rm", calls)

    def bundle_tool(self, *args: str):
        (self.root / "home").mkdir(exist_ok=True)
        return subprocess.run(
            [BASH, str(self.src / "deploy/make-release-bundle.sh"), *args],
            env=self.install_env(),
            capture_output=True,
            text=True,
            timeout=60,
        )

    def copied(self) -> list[str]:
        calls = self.root / "home/crane-calls"
        lines = calls.read_text().splitlines() if calls.exists() else []
        return [line.split()[1] for line in lines if line.startswith("copy ")]

    def test_store_stages_each_repositorys_images_then_assembles(self):
        store = self.root / "store"
        example = (self.src / "deploy/tenant.env.example").read_text()
        # Package names as this release pins them (private or public-*).
        repos = sorted(
            str(self.pin(key, example)).split("@")[0]
            for key in ("APP_IMAGE_REF", "AGENT_BRIDGE_IMAGE_REF")
        )
        only = ",".join(repo.removeprefix("ghcr.io/bawthub/") for repo in repos)
        staged = self.bundle_tool("--store", str(store), "--only", only)
        self.assertEqual(staged.returncode, 0, staged.stderr)
        self.assertEqual(sorted(ref.split("@")[0] for ref in self.copied()), repos)
        self.assertFalse(any(self.root.glob("bawthub-release-*")))
        out = self.root / "bundle"
        built = self.bundle_tool("--store", str(store), "--out", str(out))
        self.assertEqual(built.returncode, 0, built.stderr)
        self.assertIn("app@", built.stderr)
        self.assertIn("is already staged", built.stderr)
        copies = self.copied()
        # Each image is copied once across both runs.
        self.assertEqual(len(copies), len(set(copies)))
        example = (self.src / "deploy/tenant.env.example").read_text()
        self.assertEqual(
            len(copies),
            len(set(re.findall(r"ghcr\.io/bawthub/[^@\s]+@sha256:\w{64}", example))),
        )
        self.assertTrue((out / "registry/docker/registry/v2").is_dir())
        self.assertTrue((store / "docker/registry/v2").is_dir())

    def test_store_refuses_an_image_the_release_does_not_pin(self):
        result = self.bundle_tool("--store", str(self.root / "s"), "--only", "nope")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("pins no ghcr.io/bawthub/nope image", result.stderr)
        # Names are literal: a dot does not match agent-bridge.
        dotted = self.bundle_tool(
            "--store", str(self.root / "s"), "--only", "agent.bridge"
        )
        self.assertNotEqual(dotted.returncode, 0)
        self.assertEqual(self.copied(), [])
        self.assertNotEqual(self.bundle_tool("--only", "app").returncode, 0)

    def test_bundle_fresh_install_needs_no_repository_and_serves_images_locally(self):
        bundle = self.make_bundle("bundle")
        result = self.run_bundle(bundle)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.dir / ".git").exists())
        self.assertTrue((self.dir / ".bawthub-source").exists())
        self.assertEqual(
            self.env_file.read_text(),
            (self.src / "deploy/tenant.env.example").read_text(),
        )
        self.assertEqual(self.bootstrap_calls(), ["up"])
        mirror = (self.root / "home/bootstrap-mirror").read_text().split()
        calls = (self.root / "home/docker-calls").read_text()
        self.assert_loopback_registry(mirror, calls, bundle)

    def assert_loopback_registry(
        self, mirror: list[str], calls: str, bundle: Path, starts: int = 1
    ) -> None:
        # The daemon's own loopback, never a port published to this host:
        # Docker Desktop's daemon runs in a VM and can't reach the Mac's
        # loopback (TASK-2507, found on a Mac with Docker Desktop defaults).
        self.assertEqual(len(mirror), 1)
        self.assertRegex(mirror[0], r"^127\.0\.0\.1:\d+$")
        port = mirror[0].split(":")[1]
        self.assertTrue(49152 <= int(port) < 65536)
        runs = [
            c
            for c in calls.splitlines()
            if c.startswith("run -d --name bawthub-bundle-registry-")
        ]
        self.assertEqual(len(runs), starts)
        self.assertIn("--network host", runs[-1])
        # Readable bind evidence even when the daemon's default driver is "none".
        self.assertIn("--log-driver local", runs[-1])
        ports = [r.split("REGISTRY_HTTP_ADDR=127.0.0.1:")[1].split()[0] for r in runs]
        self.assertEqual(len(set(ports)), len(ports))  # a retry never reuses a port
        self.assertIn(f"REGISTRY_HTTP_ADDR=127.0.0.1:{port}", runs[-1])
        self.assertNotIn(" -p ", runs[-1])
        self.assertIn(f"-v {bundle}/registry:/var/lib/registry:ro", runs[-1])
        # Readiness is checked inside the container, where the listener is.
        self.assertIn(
            f"wget -q -T 2 -Y off -O /dev/null http://127.0.0.1:{port}/v2/", calls
        )
        self.assertIn("rm -f bawthub-bundle-registry-", calls)

    def test_bundle_registry_retries_a_taken_port(self):
        bundle = self.make_bundle("bundle")
        result = self.run_bundle(bundle, FAKE_REGISTRY_BUSY="2")
        self.assertEqual(result.returncode, 0, result.stderr)
        mirror = (self.root / "home/bootstrap-mirror").read_text().split()
        calls = (self.root / "home/docker-calls").read_text()
        self.assert_loopback_registry(mirror, calls, bundle, starts=3)

    def test_bundle_registry_never_trusts_another_service_on_its_port(self):
        # Host networking shares the namespace: something already on the port
        # can answer /v2/ before the new registry has lost the bind.
        bundle = self.make_bundle("bundle")
        result = self.run_bundle(bundle, FAKE_REGISTRY_SQUATTED="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        mirror = (self.root / "home/bootstrap-mirror").read_text().split()
        calls = (self.root / "home/docker-calls").read_text()
        self.assert_loopback_registry(mirror, calls, bundle, starts=2)
        runs = [
            c
            for c in calls.splitlines()
            if c.startswith("run -d --name bawthub-bundle-registry-")
        ]
        first = runs[0].split("REGISTRY_HTTP_ADDR=127.0.0.1:")[1].split()[0]
        self.assertNotEqual(mirror[0], f"127.0.0.1:{first}")

    def test_bundle_registry_bind_is_readable_when_the_daemon_logs_nothing(self):
        bundle = self.make_bundle("bundle")
        result = self.run_bundle(bundle, FAKE_DAEMON_LOG_DRIVER="none")
        self.assertEqual(result.returncode, 0, result.stderr)
        mirror = (self.root / "home/bootstrap-mirror").read_text().split()
        calls = (self.root / "home/docker-calls").read_text()
        self.assert_loopback_registry(mirror, calls, bundle)

    def test_bundle_registry_that_never_starts_stops_the_install(self):
        bundle = self.make_bundle("bundle")
        result = self.run_bundle(bundle, FAKE_REGISTRY_BUSY="9")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("did not start", result.stderr)
        self.assertEqual(self.bootstrap_calls(), [])

    def test_damaged_bundle_changes_nothing(self):
        bundle = self.make_bundle("bundle")
        with (bundle / "source.tar").open("ab") as tar:
            tar.write(b"x")
        result = self.run_bundle(bundle)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("damaged", result.stderr)
        self.assertFalse(self.dir.exists())
        self.assertEqual(self.bootstrap_calls(), [])

    def test_bundle_with_unsafe_path_is_refused(self):
        bundle = self.make_bundle("bundle")
        with tarfile.open(bundle / "source.tar", "a") as tar:
            tar.addfile(tarfile.TarInfo("deploy/../../escape"))
        sums = subprocess.run(
            ["sha256sum", "install.sh", "release.txt", "source.tar", "published-pins"],
            cwd=bundle,
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        (bundle / "SHA256SUMS").write_text(sums)
        result = self.run_bundle(bundle)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unsafe path", result.stderr)
        self.assertEqual(self.bootstrap_calls(), [])

    def test_newer_bundle_updates_like_a_release_and_keeps_local_files(self):
        (self.src / "deploy/retired.txt").write_text("old release file\n")
        self.commit_src("release with a file the next one drops")
        self.assertEqual(self.run_bundle(self.make_bundle("b1")).returncode, 0)
        self.assertEqual(
            self.run_install("configure", "--microphone", "off").returncode, 0
        )
        custom = "ghcr.io/example/pocket-tts@sha256:" + "c" * 64
        self.env_file.write_text(
            self.env_file.read_text().replace(
                f"POCKET_IMAGE_REF={self.pin('POCKET_IMAGE_REF')}",
                f"POCKET_IMAGE_REF={custom}",
            )
        )
        (self.dir / "deploy/my-notes.txt").write_text("mine\n")
        (self.src / "deploy/retired.txt").unlink()
        new = self.publish_release("d")
        result = self.run_bundle(self.make_bundle("b2"), "update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.pin("APP_IMAGE_REF"), new["APP"])
        self.assertEqual(self.pin("POCKET_IMAGE_REF"), custom)
        self.assertIsNone(self.pin("CPU_STT_IMAGE_REF"))
        self.assertFalse((self.dir / "deploy/retired.txt").exists())
        self.assertEqual((self.dir / "deploy/my-notes.txt").read_text(), "mine\n")
        self.assertEqual(self.bootstrap_calls()[-1].split()[:2], ["update", "--pins"])
        # The installed copy repairs with the installed release, offline.
        repair = self.run_install(BAWTHUB_REPO=str(self.root / "no-such-repo"))
        self.assertEqual(repair.returncode, 0, repair.stderr)
        self.assertIn("installed from a bundle", repair.stderr)
        self.assertEqual(self.bootstrap_calls()[-1], "up")

    def test_failed_bundle_update_restores_the_previous_release_files(self):
        # TASK-2917: a bundle install on a Mac. The rollback must start the old pins with the
        # old release's files, and leave a clean tree for the next bundle.
        (self.src / "deploy/compose-marker.txt").write_text("release one\n")
        (self.src / "deploy/dropped-later.txt").write_text("only in one\n")
        self.commit_src("release one")
        self.assertEqual(self.run_bundle(self.make_bundle("b1")).returncode, 0)
        release_one = (self.dir / ".bawthub-release").read_text()
        (self.src / "deploy/compose-marker.txt").write_text("release two\n")
        (self.src / "deploy/dropped-later.txt").unlink()
        (self.src / "deploy/added-later.txt").write_text("only in two\n")
        self.commit_src("release two files")
        self.publish_release("d")
        (self.dir / "deploy/my-notes.txt").write_text("mine\n")
        result = self.run_bundle(self.make_bundle("b2"), "update", FAKE_UPDATE_RC="5")
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertEqual(
            (self.dir / "deploy/compose-marker.txt").read_text(), "release one\n"
        )
        self.assertTrue((self.dir / "deploy/dropped-later.txt").exists())
        self.assertFalse((self.dir / "deploy/added-later.txt").exists())
        self.assertEqual((self.dir / "deploy/my-notes.txt").read_text(), "mine\n")
        self.assertEqual((self.dir / ".bawthub-release").read_text(), release_one)
        ran = (self.root / "home/bootstrap-release").read_text()
        self.assertTrue(ran.endswith(release_one), ran)
        # The restored tree verifies, so the next bundle applies normally.
        again = self.run_bundle(self.make_bundle("b3"), "update")
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertTrue((self.dir / "deploy/added-later.txt").exists())

    def test_going_back_removes_a_container_holding_the_newer_releases_file(self):
        # The release going back may be too old to check this itself.
        (self.src / "deploy/compose").mkdir(exist_ok=True)
        (self.src / "deploy/compose/forward.cjs").write_text("one\n")
        self.commit_src("release one")
        self.assertEqual(self.run_bundle(self.make_bundle("b1")).returncode, 0)
        (self.src / "deploy/compose/forward.cjs").write_text("two\n")
        self.commit_src("release two")
        self.publish_release("d")
        two = self.make_bundle("b2")
        calls = self.root / "home/docker-calls"
        named = self.env_file.read_text()
        legacy = named.replace("TENANT_NAME=", "COMPOSE_PROJECT_NAME=")
        self.assertNotEqual(named, legacy)
        for manifest, held, removed in (
            (named, "two", 1),
            (named, "one", 0),
            (legacy, "two", 1),
        ):
            with self.subTest(held=held, legacy=manifest == legacy):
                self.env_file.write_text(manifest)
                calls.unlink(missing_ok=True)
                result = self.run_bundle(
                    two, "update", FAKE_UPDATE_RC="5", FAKE_HELD=held
                )
                self.assertEqual(result.returncode, 3, result.stderr)
                self.assertEqual(
                    calls.read_text().splitlines().count("rm -f held-container"),
                    removed,
                )
        self.assertEqual(self.bootstrap_calls()[-1], "up")

    def test_failed_bundle_update_over_a_clone_keeps_the_bundle_files(self):
        # TASK-2917 review: the clone's stale HEAD still tracks a file the
        # bundle dropped. Rollback must neither replace the operator's file
        # there nor bring the dropped one back.
        (self.src / "deploy/old.txt").write_text("from the clone\n")
        self.commit_src("clone release with old.txt")
        self.assertEqual(self.run_install().returncode, 0)
        (self.src / "deploy/old.txt").unlink()
        self.commit_src("release that drops old.txt")
        b1 = self.run_bundle(self.make_bundle("b1"), "update")
        self.assertEqual(b1.returncode, 0, b1.stderr)
        self.assertFalse((self.dir / "deploy/old.txt").exists())
        self.publish_release("d")
        b2 = self.make_bundle("b2")
        (self.dir / "deploy/old.txt").write_text("mine\n")
        failed = self.run_bundle(b2, "update", FAKE_UPDATE_RC="5")
        self.assertEqual(failed.returncode, 3, failed.stderr)
        self.assertEqual((self.dir / "deploy/old.txt").read_text(), "mine\n")
        (self.dir / "deploy/old.txt").unlink()
        failed = self.run_bundle(b2, "update", FAKE_UPDATE_RC="5")
        self.assertEqual(failed.returncode, 3, failed.stderr)
        self.assertFalse((self.dir / "deploy/old.txt").exists())

    def test_bundle_without_installer_files_is_refused(self):
        bundle = self.make_bundle("bundle")
        subprocess.run(
            [
                "tar",
                "--delete",
                "-f",
                str(bundle / "source.tar"),
                "deploy/bootstrap.sh",
            ],
            check=True,
        )
        sums = subprocess.run(
            ["sha256sum", "install.sh", "release.txt", "source.tar", "published-pins"],
            cwd=bundle,
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        (bundle / "SHA256SUMS").write_text(sums)
        result = self.run_bundle(bundle)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not a BawtHub release", result.stderr)
        self.assertFalse(self.dir.exists())

    # ── Signed release (TASK-2589) ───────────────────────────────────────
    # Real Sigstore checks run in the signing proof; these cover the
    # stamping and every refusal that happens before cosign is needed.

    SIGNER = "sample-org/sample-repo"

    def build_bundle(self, name: str, *args: str):
        (self.root / "home").mkdir(exist_ok=True)
        return subprocess.run(
            [
                BASH,
                str(self.src / "deploy/make-release-bundle.sh"),
                "--out",
                str(self.root / name),
                *args,
            ],
            env=self.install_env(),
            capture_output=True,
            text=True,
            timeout=60,
        )

    def make_signed_bundle(self, name: str) -> Path:
        result = self.build_bundle(name, "--signer", self.SIGNER)
        self.assertEqual(result.returncode, 0, result.stderr)
        return self.root / name

    def test_signed_bundle_stamps_only_the_bundled_installer(self):
        bundle = self.make_signed_bundle("signed")
        stamped = (bundle / "install.sh").read_text()
        self.assertEqual(stamped.count(f'\nRELEASE_SIGNER="{self.SIGNER}"\n'), 1)
        self.assertNotIn('\nRELEASE_SIGNER=""\n', stamped)
        self.assertTrue(os.access(bundle / "install.sh", os.X_OK))
        shipped = subprocess.run(
            ["tar", "-xOf", str(bundle / "source.tar"), "deploy/install.sh"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        self.assertEqual(shipped, (DEPLOY / "install.sh").read_text())
        self.assertEqual(
            stamped,
            shipped.replace(
                '\nRELEASE_SIGNER=""\n', f'\nRELEASE_SIGNER="{self.SIGNER}"\n'
            ),
        )
        subprocess.run(
            ["sha256sum", "--status", "-c", "SHA256SUMS"], cwd=bundle, check=True
        )

    def test_unsigned_bundle_installer_is_not_stamped(self):
        bundle = self.make_bundle("bundle")
        self.assertEqual(
            (bundle / "install.sh").read_text(), (DEPLOY / "install.sh").read_text()
        )

    def test_signed_bundle_without_its_signature_is_refused_before_any_change(self):
        bundle = self.make_signed_bundle("signed")
        result = self.run_bundle(bundle)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("could not be verified", result.stderr)
        self.assertIn("release.sigstore.json is missing", result.stderr)
        self.assertFalse(self.dir.exists())

    def file_curl(self) -> None:
        """curl that serves file:// URLs for `-o OUT URL` (the release fetch)."""
        self._exe(
            self.bin / "curl",
            "#!/bin/sh\nout=\nurl=\n"
            'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; file://*) url="$1" ;; esac; shift; done\n'
            '[ -n "$url" ] || exit 0\n'
            'cp "${url#file://}" "$out"\n',
        )

    def test_signed_installer_alone_refuses_a_release_it_cannot_download(self):
        bundle = self.make_signed_bundle("signed")
        lone = self.root / "lone"
        lone.mkdir()
        shutil.copy(bundle / "install.sh", lone / "install.sh")
        self.file_curl()
        result = subprocess.run(
            [BASH, str(lone / "install.sh")],
            env=self.install_env(
                BAWTHUB_REPO=str(self.src),
                BAWTHUB_RELEASE_URL=f"file://{self.root / 'empty'}",
            ),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Could not download install.sh", result.stderr)
        self.assertFalse(self.dir.exists())

    def test_signed_installer_alone_refuses_an_unsigned_download(self):
        folder = self.online_folder("online", verified=False)
        (folder / "release.sigstore.json").write_text("{}\n")
        self.file_curl()
        result = subprocess.run(
            [BASH, "-s"],
            input=(folder / "install.sh").read_text(),
            env=self.install_env(
                BAWTHUB_REPO=str(self.root / "no-such-repo"),
                BAWTHUB_RELEASE_URL=f"file://{folder}",
            ),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("could not be verified", result.stderr)
        self.assertFalse(self.dir.exists())

    def test_piped_signed_installer_fetches_and_runs_its_release(self):
        # curl ... | bash: no script file and no folder beside it. Tagged like
        # a published release, so SHA256SUMS also lists install.ps1.
        folder = self.online_folder("online", tag="v1.2.3")
        self.assertIn(" install.ps1\n", (folder / "SHA256SUMS").read_text())
        self.file_curl()
        result = subprocess.run(
            [BASH, "-s"],
            input=(folder / "install.sh").read_text(),
            env=self.install_env(
                BAWTHUB_REPO=str(self.root / "no-such-repo"),
                BAWTHUB_RELEASE_URL=f"file://{folder}",
            ),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Downloading the BawtHub release", result.stderr)
        self.assertEqual(
            (result.stdout + result.stderr).count("Your bots. Your space."), 1
        )
        self.assertEqual(self.bootstrap_calls(), ["up"])
        self.assertEqual(
            self.env_file.read_text(),
            (self.src / "deploy/tenant.env.example").read_text(),
        )

    @unittest.skipUnless(shutil.which("node"), "bh needs Node.js")
    def test_cli_only_signed_install_updates_from_its_signed_release(self):
        url, token = self.cli_only_fixture()
        # Every copy passes the signature check (real cosign runs in the signing proof).
        installer = self.src / "deploy/install.sh"
        installer.write_text(
            installer.read_text().replace(
                "\nrelease_verify() {\n",
                "\nrelease_verify() { return 0; }\nrelease_verify_unused() {\n",
                1,
            )
        )
        self.commit_src("verify stub")

        def signed(name: str, tag: str) -> Path:
            folder = self.online_folder(name, verified=False, tag=tag)
            (folder / "release.sigstore.json").write_text("{}\n")
            return folder

        first = signed("v1", "v1.2.3")
        self.file_curl()
        env = dict(
            BAWTHUB_REPO=str(self.root / "no-such-repo"),
            BAWTHUB_URL=url,
            BAWTHUB_TOKEN=token,
            BAWTHUB_NONINTERACTIVE="1",
            SHELL="/bin/bash",
        )
        result = subprocess.run(
            [BASH, "-s", "install", "--cli-only"],
            input=(first / "install.sh").read_text(),
            env=self.install_env(BAWTHUB_RELEASE_URL=f"file://{first}", **env),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Downloading the BawtHub release", result.stderr)
        self.assertFalse((self.dir / "deploy/next-release.txt").exists())
        (self.src / "deploy/next-release.txt").write_text("v1.2.4\n")
        self.commit_src("next release")
        second = signed("v2", "v1.2.4")
        ran = subprocess.run(
            [str(self.root / "home/.local/bin/bh"), "update"],
            stdin=subprocess.DEVNULL,
            env=self.install_env(
                BAWTHUB_RELEASE_URL=f"file://{second}", BAWTHUB_NONINTERACTIVE="1"
            ),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(ran.returncode, 0, ran.stdout + ran.stderr)
        self.assertIn("Downloading the BawtHub release", ran.stderr)
        self.assertEqual((self.dir / "deploy/next-release.txt").read_text(), "v1.2.4\n")
        self.assertFalse((self.root / "home/docker-calls").exists())

    def test_signed_install_updates_from_the_latest_signed_release(self):
        # TASK-3538: the installed (unstamped) installer must fetch the next
        # signed release on update, not repair the one it has.
        installer = self.src / "deploy/install.sh"
        installer.write_text(
            installer.read_text().replace(
                "\nrelease_verify() {\n",
                "\nrelease_verify() { return 0; }\nrelease_verify_unused() {\n",
                1,
            )
        )
        self.commit_src("verify stub")

        def signed(name: str, tag: str) -> Path:
            folder = self.online_folder(name, verified=False, tag=tag)
            (folder / "release.sigstore.json").write_text("{}\n")
            return folder

        first = signed("v1", "v1.2.3")
        self.file_curl()
        env = dict(
            BAWTHUB_REPO=str(self.root / "no-such-repo"), BAWTHUB_NONINTERACTIVE="1"
        )
        result = subprocess.run(
            [BASH, "-s", "install"],
            input=(first / "install.sh").read_text(),
            env=self.install_env(BAWTHUB_RELEASE_URL=f"file://{first}", **env),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("RELEASE_SIGNER=", (self.dir / ".bawthub-release").read_text())
        (self.src / "deploy/next-release.txt").write_text("v1.2.4\n")
        self.commit_src("next release")
        second = signed("v2", "v1.2.4")
        ran = subprocess.run(
            [BASH, str(self.dir / "deploy/install.sh"), "update"],
            stdin=subprocess.DEVNULL,
            env=self.install_env(BAWTHUB_RELEASE_URL=f"file://{second}", **env),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(ran.returncode, 0, ran.stdout + ran.stderr)
        self.assertIn("Downloading the BawtHub release", ran.stderr)
        self.assertNotIn("keeping the release installed from a bundle", ran.stderr)
        self.assertEqual((self.dir / "deploy/next-release.txt").read_text(), "v1.2.4\n")

    def test_piped_signed_installer_asks_its_menu_once(self):
        # The downloading copy's menu choice carries into the release's own
        # installer, which stays interactive without a second banner or menu.
        folder = self.online_folder("online", tag="v1.2.3")
        self.file_curl()
        status, output = self.run_terminal(
            [("Choose [1]:", "1")],
            piped=True,
            script=folder / "install.sh",
            BAWTHUB_REPO=str(self.root / "no-such-repo"),
            BAWTHUB_RELEASE_URL=f"file://{folder}",
            FAKE_SETUP="1",
        )
        self.assertEqual(status, 0, output)
        self.assertIn("Downloading the BawtHub release", output)
        self.assertEqual(output.count("Choose [1]:"), 1, output)
        self.assertEqual(output.count("Your bots. Your space."), 1, output)
        self.assertIn("/setup#code=sample-once-code", output)
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_tagged_release_stamps_both_launchers_and_signs_install_ps1(self):
        folder = self.online_folder("tagged", verified=False, tag="v1.2.3")
        installer = (folder / "install.sh").read_text()
        self.assertIn('\nRELEASE_TAG="v1.2.3"\n', installer)
        ps1 = (folder / "install.ps1").read_text()
        self.assertIn(f"\n$ReleaseRepo = '{self.SIGNER}'\n", ps1)
        self.assertIn("\n$ReleaseTag = 'v1.2.3'\n", ps1)
        self.assertIn(" install.ps1\n", (folder / "SHA256SUMS").read_text())
        subprocess.run(
            ["sha256sum", "--status", "-c", "SHA256SUMS"], cwd=folder, check=True
        )

    def test_tag_is_only_for_a_public_release(self):
        result = self.build_bundle("t", "--signer", self.SIGNER, "--tag", "v1.2.3")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--tag is for a public --no-images release", result.stderr)
        bad = self.build_bundle(
            "b", "--no-images", "--signer", self.SIGNER, "--tag", "latest"
        )
        self.assertNotEqual(bad.returncode, 0)
        self.assertIn("vMAJOR.MINOR.PATCH", bad.stderr)

    def test_bundle_builder_refuses_a_malformed_signer(self):
        result = self.build_bundle("bad", "--signer", "not a repo")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("OWNER/REPO", result.stderr)
        self.assertFalse((self.root / "bad").exists())

    # ── Signed release folder without images (public releases) ──────────

    def resum(self, folder: Path) -> None:
        files = ["install.sh", "release.txt", "source.tar", "published-pins"]
        if (folder / "install.ps1").exists():
            files.append("install.ps1")
        sums = subprocess.run(
            ["sha256sum", *files],
            cwd=folder,
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        (folder / "SHA256SUMS").write_text(sums)

    def online_folder(self, name: str, *, verified: bool = True, tag: str = "") -> Path:
        """A --no-images folder. `verified` replaces the signature check with
        a pass (real cosign runs in the signing proof), to reach what follows."""
        extra = ("--tag", tag) if tag else ()
        result = self.build_bundle(name, "--no-images", "--signer", self.SIGNER, *extra)
        self.assertEqual(result.returncode, 0, result.stderr)
        folder = self.root / name
        if verified:
            installer = folder / "install.sh"
            text = installer.read_text()
            passed = text.replace(
                "\nrelease_verify() {\n",
                "\nrelease_verify() { return 0; }\nrelease_verify_unused() {\n",
                1,
            )
            self.assertNotEqual(passed, text)
            installer.write_text(passed)
            (folder / "release.sigstore.json").write_text("{}\n")
            self.resum(folder)
        return folder

    def blank_src_pin(self, key: str) -> None:
        example = self.src / "deploy/tenant.env.example"
        text = example.read_text()
        self.assertIn(f"\n{key}=ghcr.io/", text)
        example.write_text(
            "\n".join(
                f"{key}=" if line.startswith(f"{key}=") else line
                for line in text.splitlines()
            )
            + "\n"
        )
        self.commit_src(f"release that does not pin {key} yet")

    def test_no_images_folder_is_signed_and_small(self):
        folder = self.online_folder("online", verified=False)
        self.assertEqual(
            sorted(p.name for p in folder.iterdir()),
            ["SHA256SUMS", "install.sh", "published-pins", "release.txt", "source.tar"],
        )
        self.assertIn(
            f'\nRELEASE_SIGNER="{self.SIGNER}"\n', (folder / "install.sh").read_text()
        )
        subprocess.run(
            ["sha256sum", "--status", "-c", "SHA256SUMS"], cwd=folder, check=True
        )

    def test_no_images_needs_a_signer_and_takes_no_image_options(self):
        unsigned = self.build_bundle("u", "--no-images")
        self.assertNotEqual(unsigned.returncode, 0)
        self.assertIn("--no-images needs --signer", unsigned.stderr)
        stored = self.build_bundle(
            "s",
            "--no-images",
            "--signer",
            self.SIGNER,
            "--store",
            str(self.root / "st"),
        )
        self.assertNotEqual(stored.returncode, 0)
        self.assertIn("takes no --store", stored.stderr)
        self.assertFalse((self.root / "u").exists())
        self.assertFalse((self.root / "s").exists())

    def test_unsigned_folder_without_images_is_refused(self):
        bundle = self.make_bundle("bundle")
        shutil.rmtree(bundle / "registry")
        result = self.run_bundle(bundle)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("has no images", result.stderr)
        self.assertFalse(self.dir.exists())

    def test_folder_without_images_or_signature_is_refused(self):
        folder = self.online_folder("online", verified=False)
        result = self.run_bundle(folder)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("release.sigstore.json is missing", result.stderr)
        self.assertFalse(self.dir.exists())

    def test_signed_folder_without_images_pulls_by_signed_digest(self):
        folder = self.online_folder("online")
        result = self.run_bundle(folder)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.bootstrap_calls(), ["up"])
        # No local image source: bootstrap pulls the pinned digests itself.
        self.assertEqual(
            (self.root / "home/bootstrap-mirror").read_text().split(), ["none"]
        )
        calls = self.root / "home/docker-calls"
        self.assertNotIn(
            "bawthub-bundle-registry", calls.read_text() if calls.exists() else ""
        )
        self.assertEqual(
            self.env_file.read_text(),
            (self.src / "deploy/tenant.env.example").read_text(),
        )

    def test_signed_folder_refuses_a_pin_it_does_not_publish(self):
        folder = self.online_folder("online")
        pins = folder / "published-pins"
        app = f"APP_IMAGE_REF={self.pin('APP_IMAGE_REF', (self.src / 'deploy/tenant.env.example').read_text())}"
        self.assertIn(app, pins.read_text().splitlines())
        pins.write_text(
            "".join(
                line + "\n" for line in pins.read_text().splitlines() if line != app
            )
        )
        self.resum(folder)
        result = self.run_bundle(folder)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not pin APP_IMAGE_REF to a published digest", result.stderr)
        self.assertFalse(self.dir.exists())

    def test_signed_folder_refuses_a_blank_pin(self):
        self.blank_src_pin("POCKET_IMAGE_REF")
        result = self.run_bundle(self.online_folder("online"))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "does not pin POCKET_IMAGE_REF to a published digest", result.stderr
        )
        self.assertFalse(self.dir.exists())

    def test_update_to_a_release_with_a_blank_pin_changes_nothing(self):
        self.assertEqual(self.run_install().returncode, 0)
        before = self.env_file.read_text()
        self.blank_src_pin("POCKET_IMAGE_REF")
        result = self.run_install("update")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not pin the pocket image yet", result.stderr)
        self.assertEqual(self.env_file.read_text(), before)
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_release_verify_block_is_delimited_once(self):
        text = (DEPLOY / "install.sh").read_text()
        self.assertEqual(text.count("\n# >>> release-verify "), 1)
        self.assertEqual(text.count("\n# <<< release-verify\n"), 1)
        self.assertEqual(text.count('\nRELEASE_SIGNER=""\n'), 1)

    def test_bundle_refuses_edited_release_files(self):
        bundle = self.make_bundle("bundle")
        self.assertEqual(self.run_bundle(bundle).returncode, 0)
        example = self.dir / "deploy/tenant.env.example"
        example.write_text(example.read_text() + "# local edit\n")
        result = self.run_bundle(bundle)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("changed since", result.stderr)
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_bundle_over_git_clone_then_back_to_git_releases(self):
        self.assertEqual(self.run_install().returncode, 0)
        new = self.publish_release("d")
        result = self.run_bundle(self.make_bundle("b1"), "update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.pin("APP_IMAGE_REF"), new["APP"])
        self.assertTrue((self.dir / ".bawthub-source").exists())
        # Repository unreachable (e.g. expired credentials): repair offline.
        subprocess.run(
            [
                "git",
                "-C",
                str(self.dir),
                "remote",
                "set-url",
                "origin",
                str(self.root / "gone"),
            ],
            check=True,
        )
        offline = self.run_install()
        self.assertEqual(offline.returncode, 0, offline.stderr)
        self.assertIn("keeping the release installed from a bundle", offline.stderr)
        self.assertEqual(self.bootstrap_calls()[-1], "up")
        subprocess.run(
            ["git", "-C", str(self.dir), "remote", "set-url", "origin", str(self.src)],
            check=True,
        )
        newer = self.publish_release("e")
        back = self.run_install("update")
        self.assertEqual(back.returncode, 0, back.stderr)
        self.assertEqual(self.pin("APP_IMAGE_REF"), newer["APP"])
        self.assertFalse((self.dir / ".bawthub-source").exists())
        status = subprocess.run(
            [
                "git",
                "-C",
                str(self.dir),
                "status",
                "--porcelain",
                "--untracked-files=no",
            ],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        self.assertEqual(status, "")

    def test_bundle_update_never_overwrites_a_file_it_did_not_install(self):
        self.assertEqual(self.run_bundle(self.make_bundle("b1")).returncode, 0)
        release = (self.dir / ".bawthub-release").read_text()
        mark = (self.dir / ".bawthub-source").read_text()
        (self.dir / "deploy/local-notes.txt").write_text("mine\n")
        (self.dir / "deploy/extra").write_text(
            "a file where the release has a folder\n"
        )
        (self.src / "deploy/local-notes.txt").write_text("shipped\n")
        (self.src / "deploy/extra").mkdir()
        (self.src / "deploy/extra/x.txt").write_text("shipped\n")
        self.commit_src("ship new files")
        self.publish_release("d")
        result = self.run_bundle(self.make_bundle("b2"), "update")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("already exist", result.stderr)
        self.assertIn("deploy/local-notes.txt", result.stderr)
        self.assertIn("deploy/extra", result.stderr)
        self.assertEqual((self.dir / "deploy/local-notes.txt").read_text(), "mine\n")
        self.assertTrue((self.dir / "deploy/extra").is_file())
        self.assertEqual((self.dir / ".bawthub-release").read_text(), release)
        self.assertEqual((self.dir / ".bawthub-source").read_text(), mark)
        self.assertEqual(self.bootstrap_calls(), ["up"])

    def test_file_lists_use_byte_order_when_sort_follows_the_locale(self):
        # uutils coreutils (Ubuntu 26.04): sort collates by the locale, comm
        # compares bytes and rejects input it considers unsorted.
        (self.src / "deploy/ab.txt").write_text("x\n")
        (self.src / "deploy/a_c.txt").write_text("x\n")
        self.commit_src("names whose locale and byte order differ")
        bundle = self.make_bundle("b1")
        real_sort, real_comm = shutil.which("sort"), shutil.which("comm")
        self._exe(
            self.bin / "sort",
            f"#!{sys.executable}\n"
            "import os, sys\n"
            "args = sys.argv[1:]\n"
            "opts = [a for a in args if a.startswith('-')]\n"
            "if os.environ.get('LC_ALL') == 'C' or set(opts) - {'-u'}:\n"
            f"    os.execv({real_sort!r}, [{real_sort!r}, *args])\n"
            "files = [a for a in args if not a.startswith('-')]\n"
            "text = ''.join(open(f).read() for f in files) if files else sys.stdin.read()\n"
            "lines = text.splitlines()\n"
            "if '-u' in opts: lines = list(dict.fromkeys(lines))\n"
            "key = lambda s: (''.join(c for c in s.lower() if c.isalnum()), s)\n"
            "sys.stdout.write(''.join(l + '\\n' for l in sorted(lines, key=key)))\n",
        )
        self._exe(
            self.bin / "comm",
            f"#!{sys.executable}\n"
            "import subprocess, sys\n"
            "args = sys.argv[1:]\n"
            "files = [a for a in args if not a.startswith('-') or a == '-']\n"
            "data = [sys.stdin.buffer.read() if f == '-' else open(f, 'rb').read() for f in files]\n"
            "for n, d in enumerate(data, 1):\n"
            "    lines = d.splitlines()\n"
            "    if lines != sorted(lines):\n"
            "        sys.exit(f'comm: file {n} is not in sorted order')\n"
            "stdin = data[files.index('-')] if '-' in files else None\n"
            f"r = subprocess.run([{real_comm!r}, *args], input=stdin, env={{'LC_ALL': 'C'}})\n"
            "sys.exit(r.returncode)\n",
        )
        result = self.run_bundle(bundle, LC_ALL="", LANG="C.UTF-8")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("deploy/a_c.txt", (self.dir / ".bawthub-source").read_text())

    @unittest.skipUnless(sys.platform.startswith("linux"), "C.UTF-8 locale")
    def test_bundle_update_refuses_to_replace_an_edited_non_ascii_file(self):
        utf8 = {"LC_ALL": "", "LANG": "C.UTF-8"}
        (self.src / "deploy/café.txt").write_text("shipped\n")
        self.commit_src("ship a non-ASCII file name")
        self.assertEqual(self.run_bundle(self.make_bundle("b1"), **utf8).returncode, 0)
        self.assertIn("deploy/café.txt", (self.dir / ".bawthub-source").read_text())
        (self.dir / "deploy/café.txt").write_text("mine\n")
        (self.src / "deploy/café.txt").write_text("shipped again\n")
        self.commit_src("change the non-ASCII file")
        self.publish_release("d")
        result = self.run_bundle(self.make_bundle("b2"), "update", **utf8)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.dir / "deploy/café.txt").read_text(), "mine\n")

    def test_return_to_git_never_overwrites_a_file_it_did_not_install(self):
        self.assertEqual(self.run_install().returncode, 0)
        self.publish_release("d")
        self.assertEqual(
            self.run_bundle(self.make_bundle("b1"), "update").returncode, 0
        )
        release = (self.dir / ".bawthub-release").read_text()
        (self.dir / "deploy/local-notes.txt").write_text("mine\n")
        (self.src / "deploy/local-notes.txt").write_text("shipped\n")
        self.commit_src("ship a new file")
        self.publish_release("e")
        calls = self.bootstrap_calls()
        result = self.run_install("update")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("deploy/local-notes.txt", result.stderr)
        self.assertEqual((self.dir / "deploy/local-notes.txt").read_text(), "mine\n")
        self.assertEqual((self.dir / ".bawthub-release").read_text(), release)
        self.assertTrue((self.dir / ".bawthub-source").exists())
        self.assertEqual(self.bootstrap_calls(), calls)

    def test_return_to_git_removes_bundle_files_the_release_dropped(self):
        self.assertEqual(self.run_install().returncode, 0)
        # The bundle adds a file; the clone's HEAD stays at the older release.
        (self.src / "deploy/retired.txt").write_text("bundle-only file\n")
        self.commit_src("ship a new file")
        self.publish_release("d")
        self.assertEqual(
            self.run_bundle(self.make_bundle("b1"), "update").returncode, 0
        )
        self.assertTrue((self.dir / "deploy/retired.txt").exists())
        (self.src / "deploy/retired.txt").unlink()
        self.publish_release("e")
        result = self.run_install("update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.dir / "deploy/retired.txt").exists())
        self.assertFalse((self.dir / ".bawthub-source").exists())

    def dropped_by_bundle_then_recreated_locally(self) -> None:
        """Clone release ships deploy/old.txt, a bundle drops it, the operator
        puts their own file there; the clone's index still lists the path."""
        (self.src / "deploy/old.txt").write_text("release file\n")
        self.commit_src("ship old.txt")
        self.assertEqual(self.run_install().returncode, 0)
        (self.src / "deploy/old.txt").unlink()
        self.publish_release("d")
        self.assertEqual(
            self.run_bundle(self.make_bundle("b1"), "update").returncode, 0
        )
        self.assertFalse((self.dir / "deploy/old.txt").exists())
        (self.dir / "deploy/old.txt").write_text("mine\n")

    def test_return_to_git_keeps_a_local_file_at_a_path_the_release_reships(self):
        self.dropped_by_bundle_then_recreated_locally()
        (self.src / "deploy/old.txt").write_text("shipped again\n")
        self.commit_src("reship old.txt")
        self.publish_release("e")
        result = self.run_install("update")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("deploy/old.txt", result.stderr)
        self.assertEqual((self.dir / "deploy/old.txt").read_text(), "mine\n")
        self.assertTrue((self.dir / ".bawthub-source").exists())

    def test_return_to_git_keeps_a_local_file_at_a_path_the_old_index_lists(self):
        self.dropped_by_bundle_then_recreated_locally()
        self.publish_release("e")
        result = self.run_install("update")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("deploy/old.txt", result.stderr)
        self.assertEqual((self.dir / "deploy/old.txt").read_text(), "mine\n")
        self.assertTrue((self.dir / ".bawthub-source").exists())

    def test_return_to_git_where_a_bundle_file_became_a_folder(self):
        self.assertEqual(self.run_install().returncode, 0)
        (self.src / "deploy/options").write_text("bundle file\n")
        self.commit_src("ship options as a file")
        self.publish_release("d")
        self.assertEqual(
            self.run_bundle(self.make_bundle("b1"), "update").returncode, 0
        )
        (self.src / "deploy/options").unlink()
        (self.src / "deploy/options").mkdir()
        (self.src / "deploy/options/defaults").write_text("now a folder\n")
        self.commit_src("options becomes a folder")
        self.publish_release("e")
        result = self.run_install("update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            (self.dir / "deploy/options/defaults").read_text(), "now a folder\n"
        )
        self.assertFalse((self.dir / ".bawthub-source").exists())

    def test_failed_return_to_git_can_be_retried(self):
        self.assertEqual(self.run_install().returncode, 0)
        (self.src / "deploy/retired.txt").write_text("bundle-only file\n")
        self.commit_src("ship a new file")
        self.publish_release("d")
        self.assertEqual(
            self.run_bundle(self.make_bundle("b1"), "update").returncode, 0
        )
        (self.src / "deploy/retired.txt").unlink()
        self.publish_release("e")
        lock = self.dir / ".git/index.lock"
        lock.write_text("")
        failed = self.run_install("update")
        self.assertNotEqual(failed.returncode, 0)
        self.assertTrue((self.dir / "deploy/retired.txt").exists())
        lock.unlink()
        retry = self.run_install("update")
        self.assertEqual(retry.returncode, 0, retry.stderr)
        self.assertFalse((self.dir / "deploy/retired.txt").exists())
        self.assertFalse((self.dir / ".bawthub-source").exists())


def raw_quote_risks(ps1: str) -> list[str]:
    """Bash scripts install.ps1 hands to wsl.exe that hold, or could hold, a
    double quote. Windows PowerShell 5.1 does not escape one, so bash would get
    a script cut short there and still exit 0."""
    risks = []
    heredocs = dict(re.findall(r'(?ms)^\s*\$(\w+) = @"\n(.*?)^"@', ps1))
    # Here-strings are checked where they are used, not line by line.
    code = re.sub(r'(?ms)@"\n.*?^"@', "''", ps1)
    literal = r"""'[^']*'|"(?:`.|""|[^"`])*\""""
    for line in code.splitlines():
        if line.lstrip().startswith("#"):
            continue
        for match in re.finditer(r"\bbash -c\s+(.*)", line):
            script = re.match(literal, match[1])
            if not script or '"' in script[0][1:-1]:
                risks.append(line.strip())
        for match in re.finditer(r"(?<!function )\bIn-Distro\s+(.*)", line):
            script = re.match(literal, match[1])
            if script:
                bad = '"' in script[0][1:-1]
            else:
                name = re.match(r"\(?\$(\w+)", match[1])
                bad = not name or '"' in heredocs.get(name[1], '"')
            if bad:
                risks.append(line.strip())
    return risks


class WindowsInstallerQuotingTests(unittest.TestCase):
    PS1 = (DEPLOY / "install.ps1").read_text()

    def test_no_script_reaches_wsl_with_a_raw_double_quote(self):
        self.assertGreater(self.PS1.count("In-Distro "), 5)
        self.assertEqual(raw_quote_risks(self.PS1), [])

    def test_check_catches_each_way_a_quote_gets_through(self):
        for line in (
            "  & wsl.exe -d $Distro -u root -e bash -c $wrapped",
            '  & wsl.exe -d $Distro -e bash -c "echo `"hi`""',
            "  if ((In-Distro 'echo \"hi\"') -ne 0) { }",
            '$s = @"\necho "hi"\n"@\nIn-Distro ($s -replace "`r", \'\')',
            "In-Distro $unknown",
        ):
            with self.subTest(line=line):
                self.assertEqual(len(raw_quote_risks(line)), 1)

    def test_quiet_step_command_keeps_quotes_stdin_and_exit_code(self):
        found = re.search(r'bash -c "(bash <\(echo \$encoded .*\))"', self.PS1)
        assert found
        command = found[1]
        script = 'cat\necho "== $(echo "a b")"\nexit 7\n'
        encoded = base64.b64encode(script.encode()).decode()
        result = subprocess.run(
            [BASH, "-c", command.replace("$encoded", encoded)],
            input="from stdin\n",
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.stdout, "from stdin\n== a b\n")
        self.assertEqual(result.returncode, 7)


@unittest.skipUnless(shutil.which("pwsh"), "needs PowerShell (pwsh)")
class WindowsAlreadyInstalledTests(unittest.TestCase):
    """TASK-4900: the install line on a PC that already has BawtHub."""

    PS1 = (DEPLOY / "install.ps1").read_text()

    def rerun(
        self,
        answer: str,
        state: str = "running",
        setup: str = "",
        ready: bool = True,
        retry: str = "",
        asked: str = "",
    ):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        for name, body in (
            (
                "wsl.exe",
                '#!/bin/bash\necho "$*" >> "$CALLS"\ncase "$*" in *--facts*) '
                'printf "STATE=%s\\r\\nADDRESS=http://localhost:3000\\r\\nSETUP=%s\\r\\nRETRY=%s\\r\\n" '
                '"$STATE" "$SETUP" "$RETRY" ;; *"base64 -d"*) c="${!#}"; c="${c#*echo }"; '
                'c="$(echo "${c%% *}" | base64 -d)"; case "$c" in '
                'ls*) [ ! -e "$CALLS.ran" ] || echo new.log ;; '
                "cat*) printf 'step one\\nopen https://hub.example.test/setup#code=SAMP-CODE\\n' ;; esac ;; "
                '*"bash -s -- "*) touch "$CALLS.ran" ;; esac\n',
            ),
            ("powershell.exe", '#!/bin/bash\necho "powershell $*" >> "$CALLS"\n'),
        ):
            (root / name).write_text(body)
            (root / name).chmod(0o755)
        (root / "install-helper.ps1").touch()
        log = self.PS1[self.PS1.index("# >>> install-log") :]
        log = log[: log.index("# <<< install-log")]
        helpers = self.PS1[self.PS1.index("# This script as a file") :]
        helpers = helpers[: helpers.index("# WSL 2 runs in a small virtual")]
        mode = re.findall(r"(?m)^function Test-AlwaysRunning.*$", self.PS1)[0]
        menu = self.PS1[self.PS1.index("$windowsReady = ") :]
        menu = menu[: menu.index("# ── 3. Administrator")]
        flags = "; ".join(
            f"${n} = $true"
            for n in "haveDistro haveEngine haveGpu haveNet haveLoopback haveRule wslReady".split()
        )
        (root / "menu.ps1").write_text(
            f"""$ErrorActionPreference = 'Stop'
{flags}; $haveTask = ${str(ready).lower()}; $Ports = @(80)
$Distro = 'BawtHub'; $LinuxUser = 'bawthub'; $TaskName = 't'
$Home_ = '{root}/BawtHub'; $Uninstall = $false
{log}
function Show-LogPath {{ }}
$Url = 'https://example.test/install.sh'; $SelfUrl = 'x'
$Yes = $false; $Elevated = $false; $Update = $false; $Quiet = $false
$task = $null; $AlwaysRunning = $false; $SignInOnly = $false
{f"${asked} = $true" if asked else ""}
{mode}
function Test-Admin {{ $false }}
function Get-ScriptFile {{ 'saved.ps1' }}
function Install-WindowsBh {{ }}
function Add-BhToSession {{ }}
$script:answers = [Collections.Queue]::new(@('{answer}', 'n', 'n'))
function Read-Host($p) {{ Write-Host "${{p}}:"; $script:answers.Dequeue() }}
{helpers.replace("function Get-ScriptFile {", "function Unused {")}
{menu}
Write-Host "carried on to administrator, update=$Update"
"""
        )
        done = subprocess.run(
            ["pwsh", "-NoProfile", "-File", str(root / "menu.ps1")],
            capture_output=True,
            text=True,
            timeout=60,
            env={
                **os.environ,
                "PATH": f"{root}{os.pathsep}{os.environ['PATH']}",
                "TEMP": str(root),
                "CALLS": str(root / "calls"),
                "DOTNET_SYSTEM_GLOBALIZATION_INVARIANT": "1",
                "STATE": state,
                "SETUP": setup,
                "RETRY": retry,
            },
        )
        self.assertEqual(done.stderr, "")
        saved = root / "BawtHub/install.log"
        self.log = saved.read_text() if saved.exists() else ""
        # Reading a log is not an action.
        calls = (root / "calls").read_text().splitlines()
        return done.stdout, [c for c in calls if "base64 -d" not in c]

    def test_an_address_that_was_refused_can_be_tried_again(self):
        out, calls = self.rerun("2", retry='Try the address "hub" again')
        self.assertIn('2) Try the address "hub" again', out)
        self.assertIn("7) Quit", out)
        self.assertTrue(calls[-2].endswith("-- configure --retry-address"), calls)
        self.assertIn("install.sh open; else", calls[-1])

    def test_the_linux_log_is_kept_on_windows_without_the_setup_code(self):
        self.rerun("2")
        self.assertIn("running the BawtHub installer: update", self.log)
        self.assertIn(
            "--- BawtHub installer ---\nstep one\n", self.log.replace("\r", "")
        )
        self.assertIn("setup#code=(hidden)", self.log)
        self.assertNotIn("SAMP-CODE", self.log)

    def stopped(self, linux: str) -> str:
        """The reason the window shows after the Linux installer runs `linux`."""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        # What an earlier run left must never be shown for this one.
        (root / ".bawthub-install-stopped").write_text("an old failure\n")
        (root / "BawtHub").mkdir()
        (root / "BawtHub/install.log").write_text("Could not finish: an old failure\n")
        (root / "wsl.exe").write_text(
            '#!/bin/bash\ncd "$HOME"; for last; do :; done\n'
            'case "$last" in *"bash -s"*) ' + linux + ' ;; *) bash -c "$last" ;; esac\n'
        )
        (root / "wsl.exe").chmod(0o755)
        log = self.PS1[self.PS1.index("# >>> install-log") :]
        log = log[: log.index("# <<< install-log")]
        run = self.PS1[self.PS1.index("function Invoke-LinuxInstaller") :]
        run = run[: run.index("function Show-Done")]
        (root / "run.ps1").write_text(
            f"""$Distro = 'BawtHub'; $LinuxUser = 'bawthub'; $Quiet = $false
$Home_ = '{root}/BawtHub'; $Uninstall = $false; $Url = 'https://example.test/i.sh'
{log}
{run}
Invoke-LinuxInstaller 'install'
Write-Host "$LASTEXITCODE|$script:LinuxReason"
"""
        )
        done = subprocess.run(
            ["pwsh", "-NoProfile", "-File", str(root / "run.ps1")],
            capture_output=True,
            text=True,
            timeout=60,
            env={
                **os.environ,
                "PATH": f"{root}{os.pathsep}{os.environ['PATH']}",
                "HOME": str(root),
                "DOTNET_SYSTEM_GLOBALIZATION_INVARIANT": "1",
            },
        )
        self.assertEqual(done.stderr, "")
        self.assertFalse((root / ".bawthub-install-stopped").exists())
        return done.stdout.strip()

    def test_the_window_shows_only_why_this_run_stopped(self):
        self.assertEqual(self.stopped("exit 0"), "0|")
        self.assertEqual(
            self.stopped(
                "printf 'It broke.\\n  web: no memory\\n' > .bawthub-install-stopped; exit 1"
            ),
            "1|It broke.\n  web: no memory",
        )
        self.assertIn("could not be downloaded", self.stopped("exit 6"))
        self.assertIn("without reporting why", self.stopped("exit 1"))
        # The file is handed to the installer by that name.
        self.assertIn(
            "asked",
            self.stopped(
                '[[ "$last" == *"BAWTHUB_STOP_FILE=~/.bawthub-install-stopped "* ]] '
                "&& echo asked > .bawthub-install-stopped; exit 1"
            ),
        )

    def test_the_footer_never_overrules_the_reason(self):
        stop = self.PS1[self.PS1.index("$AgainNote = ") :]
        stop = stop[: stop.index("function Show-LogPath")]
        with tempfile.TemporaryDirectory() as tmp:
            script = Path(tmp) / "stop.ps1"
            script.write_text(
                "$Uninstall = $true; $Elevated = $false; function Write-Log { }\n"
                + stop
                + 'Stop-Install "Running this again won\'t help."\n'
            )
            done = subprocess.run(
                ["pwsh", "-NoProfile", "-File", str(script)],
                capture_output=True,
                text=True,
                timeout=60,
                env={**os.environ, "DOTNET_SYSTEM_GLOBALIZATION_INVARIANT": "1"},
            )
        self.assertIn(
            "Could not finish: Running this again won't help.\n"
            "If you run the install line again, finished steps are skipped.",
            done.stdout,
        )
        # The window it was started from says the same line.
        self.assertEqual(self.PS1.count("Write-Host $AgainNote"), 2)

    def test_a_failed_download_stops_in_plain_words(self):
        part = self.PS1[self.PS1.index("$AgainNote = ") :]
        part = part[: part.index("function Invoke-Wsl(")]
        get = self.PS1[self.PS1.index("function Get-ScriptFile {") :]
        get = get[: get.index("# ── The BawtHub inside")]
        with tempfile.TemporaryDirectory() as tmp:
            piped = Path(tmp) / "piped.ps1"
            piped.write_text(
                "$ErrorActionPreference = 'Stop'; $Uninstall = $Elevated = $false\n"
                "$InstallLog = 'none'; $SelfUrl = 'http://127.0.0.1:9/install.ps1'\n"
                'function Write-Log($Text) { Write-Host "LOG $Text" }\n'
                f"{part}{get}$script = Get-ScriptFile; Write-Host 'carried on'\n"
            )
            # Run as text like irm | iex, so the script has to download itself.
            done = subprocess.run(
                [
                    "pwsh",
                    "-NoProfile",
                    "-Command",
                    f"Get-Content -Raw '{piped}' | Invoke-Expression",
                ],
                capture_output=True,
                text=True,
                timeout=60,
                env={
                    **os.environ,
                    "TEMP": tmp,
                    "DOTNET_SYSTEM_GLOBALIZATION_INVARIANT": "1",
                },
            )
        self.assertIn(
            "Could not finish: The BawtHub installer could not be downloaded. "
            "Check your internet connection.\n",
            done.stdout,
        )
        self.assertIn("LOG Download failed: http://127.0.0.1:9/", done.stdout)
        self.assertNotIn("carried on", done.stdout)
        self.assertNotIn("Invoke-WebRequest", done.stdout + done.stderr)
        # Every download to a file goes through it.
        self.assertEqual(self.PS1.count("-OutFile"), 1)

    def test_enter_opens_it_or_finishes_setup(self):
        for setup, first in (("", "1) Open BawtHub"), ("needed", "1) Finish setup")):
            with self.subTest(setup=setup):
                out, calls = self.rerun("", setup=setup)
                self.assertIn(first, out)
                self.assertIn("Address: http://localhost:3000", out)
                self.assertNotIn("12 GB", out)
                self.assertNotIn("carried on", out)
                self.assertIn("install.sh open; else", calls[-1])

    def test_other_choices_need_no_administrator(self):
        for answer, expected in (
            ("2", "bash -s -- update"),
            ("3", "bash -s -- configure"),
            ("4", "-File saved.ps1 -Uninstall"),
            ("5", "/install-helper.ps1"),
        ):
            with self.subTest(answer=answer):
                out, calls = self.rerun(answer)
                self.assertTrue(calls[-1].endswith(expected), calls)
                self.assertNotIn("carried on", out)
        for answer in ("6", "9", "x"):
            with self.subTest(answer=answer):
                out, calls = self.rerun(answer)
                self.assertEqual(len(calls), 1)
                self.assertNotIn("carried on", out)

    def test_repair_of_a_missing_windows_part_says_it_needs_permission(self):
        out, _ = self.rerun("2", ready=False)
        self.assertIn("Update or repair (Windows will ask", out)
        self.assertIn("startup task", out)
        self.assertNotIn("12 GB", out)
        self.assertIn("Nothing was changed.", out)

    def test_asking_for_a_startup_mode_skips_the_menu(self):
        for asked, plan in (
            ("AlwaysRunning", "with nobody signed in (administrator rights)"),
            ("SignInOnly", "starts when you sign in"),
        ):
            with self.subTest(asked=asked):
                out, _ = self.rerun("n", ready=False, asked=asked)
                self.assertNotIn("Choose [1]", out)
                self.assertIn(plan, out)
                self.assertIn("Update or repair BawtHub itself", out)
                self.assertIn("Nothing was changed.", out)
                out, _ = self.rerun("y", ready=False, asked=asked)
                self.assertIn("update=True", out)

    def test_a_half_finished_install_is_not_called_installed(self):
        out, _ = self.rerun("n", state="unfinished")
        self.assertIn("did not finish. To finish it", out)
        self.assertNotIn("already installed", out)
        self.assertNotIn("Choose [1]", out)


class WindowsUninstallTests(unittest.TestCase):
    """TASK-3857: uninstall runs on a default Windows and hears only real answers."""

    PS1 = (DEPLOY / "install.ps1").read_text()

    def test_every_uninstall_question_drops_early_keys_first(self):
        start = self.PS1.index("\nif ($Uninstall) {")
        block = self.PS1[start : self.PS1.index("\n}\n", start)]
        self.assertEqual(block.count("(Read-Fresh "), 4)
        for line in block.splitlines():
            if "Read-Host" in line:
                self.assertIn("Press Enter to close", line)
        self.assertEqual(block.count("-ceq 'ERASE'"), 2)

    def test_no_instruction_runs_the_script_against_the_execution_policy(self):
        for path in (DEPLOY / "install.ps1", DEPLOY.parent / "docs/INSTALL.md"):
            for line in path.read_text().splitlines():
                if 'install.ps1" -Uninstall' in line and "powershell" in line.lower():
                    self.assertRegex(line, r"-ExecutionPolicy Bypass -File")
                self.assertNotIn('& "$env:LOCALAPPDATA', line)


class HostAccessWordsTests(unittest.TestCase):
    """TASK-4384: the installer's step says what the bots may really do."""

    def provision(self, app: str, host_access: str = "1") -> str:
        source = (DEPLOY / "bootstrap.sh").read_text()
        functions = "".join(
            re.findall(rf"(?ms)^{name}\(\) \{{\n.*?^\}}\n", source)[0]
            for name in ("computer_access_state", "provision_host_access")
        )
        script = (
            f"set -Eeuo pipefail\nHOST_ACCESS={host_access}\nHOST_ACCESS_PORT=22\n"
            'log() { echo "$*"; }\nstep() { log "@step $*"; }\n'
            "uname() { echo Linux; }\nsudo() { :; }\nid() { echo sam; }\n"
            "revoke_host_access() { log revoked; }\n"
            # No SSH server: provisioning stops right after the step under test.
            "host_access_sshd_up() { return 1; }\nhost_access_wsl_sshd() { :; }\n"
            f"compose() {{ {app}; }}\n{functions}\nprovision_host_access\n"
        )
        done = subprocess.run(
            [BASH, "-c", script], capture_output=True, text=True, timeout=30
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout

    def test_the_step_follows_the_setting(self):
        for app, state, words in (
            ("echo off", "off", "they can't use it until you allow it in BawtHub"),
            ("echo on", "on", "Letting your bots run commands and Docker"),
            ("return 1", "unknown", "only while BawtHub allows it"),
            ("echo surprise", "unknown", "only while BawtHub allows it"),
        ):
            with self.subTest(app=app):
                said = self.provision(app)
                self.assertIn(f"@computer-access {state}\n", said)
                self.assertIn(words, said)
                self.assertEqual("Letting your bots" in said, state == "on")

    def test_host_access_off_only_removes_the_login(self):
        self.assertEqual(self.provision("echo on", host_access="0"), "revoked\n")


class LocalModelRelayTests(unittest.TestCase):
    """TASK-4043, TASK-4370: containers reach Ollama and llama.cpp on this computer."""

    FUNCTION = re.findall(
        r"(?ms)^local_model_relays\(\) \{\n.*?^\}\n",
        (DEPLOY / "bootstrap.sh").read_text(),
    )[0]

    def run_relays(
        self,
        *,
        kernel: str = "6.6.87.2-microsoft-standard-WSL2",
        engine: str = "Ubuntu 24.04",
        times: int = 1,
        system: str = "Linux",
        units_dir: str = "units",
        between: str = "",
    ) -> tuple[dict[str, str], list[str]]:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        (root / "osrelease").write_text(kernel + "\n")
        (root / "proxyd").write_text("")
        (root / "proxyd").chmod(0o755)
        (root / "units").mkdir()
        function = (
            self.FUNCTION.replace("/proc/sys/kernel/osrelease", str(root / "osrelease"))
            .replace("/usr/lib/systemd/systemd-socket-proxyd", str(root / "proxyd"))
            .replace("/run/systemd/system", str(root))
        )
        script = (
            f'set -Eeuo pipefail\nHOME="{root}/home"\nSYSTEMD_UNIT_DIR="{root}/units"\nlog() {{ echo "$*"; }}\n'
            f'sudo() {{ echo "sudo" >> "{root}/calls"; "$@"; }}\nuname() {{ echo {system}; }}\n'
            f'loginctl() {{ echo "loginctl $1" >> "{root}/calls"; }}\n'
            f'systemctl() {{ echo "$*" >> "{root}/calls"; }}\n'
            f'docker() {{ case "$1" in info) echo "{engine}" ;; *) echo 172.17.0.1 ;; esac; }}\n'
            f"{function}\n"
            + "local_model_relays\n" * times
            + (f"{between}\nlocal_model_relays\n" if between else "")
        )
        done = subprocess.run(
            [BASH, "-c", script], capture_output=True, text=True, timeout=30
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        calls = root / "calls"
        folder = root / units_dir
        units = (
            {f.name: f.read_text() for f in folder.iterdir()} if folder.exists() else {}
        )
        return units, calls.read_text().splitlines() if calls.exists() else []

    def test_each_usual_port_is_relayed_from_dockers_private_address_only(self):
        units, calls = self.run_relays()
        for name, port, relay in (("ollama", 11434, 21434), ("llama-cpp", 8080, 28080)):
            socket = units[f"bawthub-{name}-relay.socket"]
            self.assertIn(f"ListenStream=172.17.0.1:{relay}\n", socket)
            self.assertIn("FreeBind=yes\n", socket)
            self.assertIn(
                f" 127.0.0.1:{port}\n", units[f"bawthub-{name}-relay.service"]
            )
            self.assertIn(f"enable --now bawthub-{name}-relay.socket", calls)

    def test_an_update_leaves_a_working_relay_running(self):
        _, calls = self.run_relays(times=2)
        self.assertEqual(
            sum(c.startswith("stop ") for c in calls), 2
        )  # both from the first run

    def test_a_rerun_repairs_a_relay_that_was_cut_short(self):
        for damage in ("rm", "truncate -s 0"):
            for kind in ("socket", "service"):
                with self.subTest(damage=damage, kind=kind):
                    file = f"bawthub-ollama-relay.{kind}"
                    units, calls = self.run_relays(
                        between=f'{damage} "$SYSTEMD_UNIT_DIR/{file}"'
                    )
                    self.assertIn(
                        "172.17.0.1:21434\n", units["bawthub-ollama-relay.socket"]
                    )
                    self.assertIn(
                        " 127.0.0.1:11434\n", units["bawthub-ollama-relay.service"]
                    )
                    self.assertEqual(sum(c.startswith("stop ") for c in calls), 3)

    def test_linux_gets_the_same_relay_without_a_password(self):
        units, calls = self.run_relays(
            kernel="6.8.0-generic", units_dir="home/.config/systemd/user"
        )
        self.assertIn(
            "ListenStream=172.17.0.1:21434\n", units["bawthub-ollama-relay.socket"]
        )
        self.assertIn(
            "ListenStream=172.17.0.1:28080\n", units["bawthub-llama-cpp-relay.socket"]
        )
        self.assertIn("--user enable --now bawthub-ollama-relay.socket", calls)
        self.assertIn("loginctl enable-linger", calls)
        self.assertNotIn("sudo", calls)

    def test_docker_desktop_and_macs_get_no_relay(self):
        for kernel in ("6.8.0-generic", "6.6.87.2-microsoft-standard-WSL2"):
            self.assertEqual(
                self.run_relays(kernel=kernel, engine="Docker Desktop"), ({}, [])
            )
        self.assertEqual(self.run_relays(system="Darwin"), ({}, []))


class DeviceIdTests(unittest.TestCase):
    """TASK-4890: the id the name service recognises a computer by."""

    GUID = "0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F0"
    FUNCTION, COPY = (
        re.findall(r"(?ms)^device_id\(\) \{\n.*?^\}\n", path.read_text())[0]
        for path in (DEPLOY / "compose/https/device-id.sh", DEPLOY / "install.sh")
    )

    def device(self, kernel: str, *, machine: str = "linux-1", reg: str = "") -> str:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "osrelease").write_text(kernel + "\n")
            (root / "machine-id").write_text(machine + "\n")
            exe = root / "mnt/c/Windows/System32/reg.exe"
            exe.parent.mkdir(parents=True)
            exe.write_bytes(b"MZ\x90\x00")
            exe.chmod(0o755)
            # As on a real PC, Linux can't run a Windows program itself; WSL's
            # /init does, given its path and then its command line.
            init = root / "init"
            init.write_text(
                "#!/bin/sh\ncat > /dev/null\n"
                f'[ "$1 $2 $3" = "{exe} {exe} query" ] || exit 9\n'
                '[ "$WSL_INTEROP" = /run/WSL/1_interop ] || exit 9\n'
                + (reg or "exit 1\n")
            )
            init.chmod(0o755)
            function = (
                self.FUNCTION.replace(
                    "/proc/sys/kernel/osrelease", str(root / "osrelease")
                )
                .replace("/etc/machine-id", str(root / "machine-id"))
                .replace("/mnt/*", f"{root}/mnt/*")
                .replace(" /init ", f" {init} ")
            )
            done = subprocess.run(
                [
                    BASH,
                    "-c",
                    f"set -Eeuo pipefail\nuname() {{ echo Linux; }}\n{function}\ndevice_id",
                ],
                capture_output=True,
                text=True,
                timeout=20,
            )
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        return done.stdout.strip()

    def windows(self, guid: str) -> str:
        return (
            "printf '\\r\\nHKEY_LOCAL_MACHINE\\\\SOFTWARE\\\\Microsoft\\\\Cryptography\\r\\n"
            f"    MachineGuid    REG_SZ    {guid}\\r\\n\\r\\n'\n"
        )

    def test_the_installer_carries_the_same_function(self):
        self.assertEqual(self.FUNCTION, self.COPY)

    def test_wsl_uses_windows_own_id_so_it_outlives_the_linux_system(self):
        wsl = "6.6.87.2-microsoft-standard-WSL2"
        ours = self.device(wsl, machine="linux-1", reg=self.windows(self.GUID))
        self.assertRegex(ours, r"^[0-9a-f]{64}$")
        self.assertEqual(
            ours,
            self.device(wsl, machine="linux-2", reg=self.windows(self.GUID.lower())),
        )
        other = self.windows(self.GUID.replace("0F1E", "AAAA"))
        self.assertNotEqual(ours, self.device(wsl, reg=other))
        # No answer sends nothing, never the Linux system's own id.
        self.assertEqual(self.device(wsl), "")
        self.assertEqual(self.device(wsl, reg="echo ERROR: Access is denied.\n"), "")

    def test_linux_keeps_its_machine_id(self):
        plain = self.device("6.8.0-generic", reg=self.windows(self.GUID))
        self.assertEqual(
            plain, hashlib.sha256(b"bawthub-device:v1:linux-1").hexdigest()
        )


class WindowsAddressCheckTests(unittest.TestCase):
    """TASK-5036: inside Windows, Windows itself says whether the address answers."""

    FUNCTION = re.findall(
        r"(?ms)^address_answers\(\) \{\n.*?^\}\n", (DEPLOY / "install.sh").read_text()
    )[0]
    URL = "https://hub.example.test"

    def answers(
        self,
        windows: str,
        *,
        kernel: str = "6.18-microsoft-standard-WSL2",
        url: str = URL,
        asks: str = URL,
    ):
        """Whether it answers, and who was asked. Linux's own curl always says yes."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "osrelease").write_text(kernel + "\n")
            exe = root / "mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
            exe.parent.mkdir(parents=True)
            exe.write_bytes(b"MZ\x90\x00")
            init = root / "init"
            init.write_text(
                "#!/bin/sh\ncat > /dev/null\n"
                f'[ "$1 $2" = "{exe} {exe}" ] || exit 9\n'
                '[ "$WSL_INTEROP" = /run/WSL/1_interop ] || exit 9\n'
                f'echo windows >> "{root}/asked"\n'
                f'case "$*" in *"\'{asks}/api/health\'"*) ;; *) exit 9 ;; esac\n'
                + windows
            )
            init.chmod(0o755)
            function = (
                self.FUNCTION.replace(
                    "/proc/sys/kernel/osrelease", str(root / "osrelease")
                )
                .replace("/mnt/*", f"{root}/mnt/*")
                .replace(" /init ", f" {init} ")
            )
            done = subprocess.run(
                [
                    BASH,
                    "-c",
                    f'set -Eeuo pipefail\ncurl() {{ echo linux >> "{root}/asked"; }}\n'
                    f"{function}\nif address_answers {url}; then echo yes; else echo no; fi",
                ],
                capture_output=True,
                text=True,
                timeout=20,
            )
            self.assertEqual((done.returncode, done.stderr), (0, ""))
            return done.stdout.strip(), (root / "asked").read_text().split()

    def test_windows_answer_decides(self):
        self.assertEqual(self.answers("printf '200\\r\\n'\n"), ("yes", ["windows"]))
        # 000: Windows could not reach it, even if Linux can.
        for code in ("000", "503"):
            self.assertEqual(
                self.answers(f"printf '{code}\\r\\n'\n"), ("no", ["windows"])
            )

    def test_localhost_is_asked_over_ipv4(self):
        self.assertEqual(
            self.answers(
                "printf '200\\r\\n'\n",
                url="http://localhost:3000",
                asks="http://127.0.0.1:3000",
            ),
            ("yes", ["windows"]),
        )

    def test_linux_asks_when_windows_cannot_or_is_not_there(self):
        self.assertEqual(self.answers("exit 1\n"), ("yes", ["windows", "linux"]))
        self.assertEqual(
            self.answers("exit 1\n", kernel="6.8.0-generic"), ("yes", ["linux"])
        )


@unittest.skipUnless(shutil.which("pwsh"), "needs PowerShell (pwsh)")
class WindowsLinuxStartupTests(unittest.TestCase):
    """TASK-4249: a wsl.exe that never returns no longer freezes the install."""

    STEP = re.findall(
        r"(?ms)^# >>> linux-startup\n.*?^# <<< linux-startup\n",
        (DEPLOY / "install.ps1").read_text(),
    )[0]
    ALWAYS_RUNNING = re.findall(
        r"(?m)^function Test-AlwaysRunning.*$", (DEPLOY / "install.ps1").read_text()
    )[0]
    # Like Windows' own, wsl.exe starts the real one as a child.
    WSL = r"""#!/bin/bash
cd "$(dirname "$0")"
echo "wsl $*" >> calls
starts=$(grep -c ^start-task calls)
hang() { sleep 300 & echo $! >> children; wait; }
case "$1" in --*) [ "$MODE" != dead ] || hang ;; esac
case "$*" in
  "--list --verbose")
    [ "$MODE" != no-list ] || exit 1
    [ "$starts" = 0 ] || [ "$MODE" = task-fails ] || own=Running
    printf '  NAME  STATE  VERSION\r\n* BawtHub  %s  2\r\n' "${own:-Stopped}"
    printf '  Ubuntu  %s  2\r\n' "${OTHER:-Stopped}"
    exit 0 ;;
  --*) exit 0 ;;
esac
[ "${*: -2:1}" = -c ] || exit 9
case "$MODE" in
  dead) hang ;;
  recovers) [ "$starts" -ge 2 ] || hang ;;
  error) exit 1 ;;
  slow) [ "$(grep -c "^wsl -d" calls)" -ge 4 ] || state=starting ;;
  stays-starting) state=starting ;;
esac
systemctl() { echo "${state:-degraded}"; }
export -f systemctl; export state
exec bash -c "${*: -1}"
"""
    TASKKILL = """#!/bin/bash
echo "taskkill $*" >> "$(dirname "$0")/calls"
[ "$1 $2 $3" = "/T /F /PID" ] || exit 1
kill -9 "$4" $(pgrep -P "$4")
"""

    def start(
        self,
        mode: str,
        logon: str = "S4U",
        rights: tuple[str, ...] = (),
        other: str = "",
    ) -> tuple[str, list[str]]:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        for name, body in (("wsl.exe", self.WSL), ("taskkill.exe", self.TASKKILL)):
            (root / name).write_text(body)
            (root / name).chmod(0o755)
        (root / "calls").write_text("")
        step = self.STEP
        for name, seconds in (
            ("TryLimit", 2),
            ("TaskWait", 3),
            ("FirstWait", 5),
            ("SecondWait", 7),
            ("BootLimit", 12),
        ):
            step, found = re.subn(rf"(?m)^\${name} = \d+", f"${name} = {seconds}", step)
            self.assertEqual(found, 1)
        (root / "step.ps1").write_text(
            f"""$ErrorActionPreference = 'Stop'
$env:PATH = '{root}:' + $env:PATH
$env:MODE = '{mode}'
$env:OTHER = '{other}'
$Distro = 'BawtHub'; $TaskName = 'BawtHub (sam)'
function Say([string]$Text) {{ Write-Output "say: $Text" }}
function Stop-Install([string]$Message) {{ Write-Output "stopped: $Message"; break }}
{self.ALWAYS_RUNNING}
function Get-ScheduledTask {{ [CmdletBinding()] param($TaskName) @{{ Principal = @{{ LogonType = '{logon}' }} }} }}
$script:rights = [Collections.Queue]::new(@({", ".join(f"'{r}'" for r in rights)}))
function Read-Linux($Command, $User) {{ $script:rights.Dequeue() }}
function Stop-ScheduledTask {{ [CmdletBinding()] param($TaskName) Add-Content '{root}/calls' 'stop-task' }}
function Start-ScheduledTask {{ [CmdletBinding()] param($TaskName) Add-Content '{root}/calls' 'start-task' }}
{step}
if (Test-Path '{root}/children') {{
  Get-Content '{root}/children' | ForEach-Object {{
    if (Get-Process -Id $_ -ErrorAction SilentlyContinue) {{ Write-Output 'left running' }} }}
}}
Write-Output 'carried on'
"""
        )
        done = subprocess.run(
            ["pwsh", "-NoProfile", "-File", str(root / "step.ps1")],
            capture_output=True,
            text=True,
            timeout=90,
        )
        self.assertEqual(done.stderr, "")
        calls = (root / "calls").read_text().splitlines()
        # All of WSL restarts only for a sign-in task, and only when WSL says no
        # other Linux system is running.
        stops = {c for c in calls if "--shutdown" in c or "--terminate" in c}
        alone = logon != "S4U" and not other and mode not in ("dead", "no-list")
        self.assertEqual(
            stops, {"wsl --shutdown" if alone else "wsl --terminate BawtHub"}
        )
        self.assertNotIn("left running", done.stdout)
        return done.stdout, calls

    def test_a_working_start_is_not_restarted(self):
        out, calls = self.start("fine")
        self.assertIn("carried on", out)
        self.assertEqual(
            calls[:3], ["stop-task", "wsl --terminate BawtHub", "start-task"]
        )
        self.assertEqual(len(calls), 4)

    def test_a_sign_in_task_starts_linux_before_anything_looks_inside(self):
        out, calls = self.start("fine", "Interactive", ("ORDINARY",))
        self.assertIn("carried on", out)
        states = "wsl --list --verbose"
        self.assertEqual(
            calls[:-1], ["stop-task", states, "wsl --shutdown", "start-task", states]
        )
        self.assertTrue(calls[-1].startswith("wsl -d BawtHub "))
        # Never started by the task, or WSL can't say: stop without looking inside.
        for mode in ("task-fails", "no-list"):
            with self.subTest(mode=mode):
                out, calls = self.start(mode, "Interactive")
                self.assertIn("stopped: ", out)
                self.assertNotIn("carried on", out)
                self.assertFalse([c for c in calls if c.startswith("wsl -d")])

    def test_another_running_linux_is_left_alone(self):
        out, calls = self.start("fine", "Interactive", ("ORDINARY",), "Running")
        self.assertIn("carried on", out)
        self.assertEqual(calls.count("start-task"), 1)
        out, _ = self.start("fine", "Interactive", ("ADMIN", "ADMIN"), "Running")
        self.assertIn("Save your work in Ubuntu, run wsl --shutdown", out)
        self.assertNotIn("carried on", out)

    def test_a_slow_first_boot_is_waited_for(self):
        # Three "starting" answers take longer than the 5 s allowed for silence.
        out, calls = self.start("slow")
        self.assertIn("carried on", out)
        self.assertEqual(calls.count("start-task"), 1)

    def test_a_boot_that_never_settles_carries_on(self):
        out, calls = self.start("stays-starting")
        self.assertIn("carried on", out)
        self.assertEqual(calls.count("start-task"), 1)

    def test_a_stuck_linux_recovers_after_one_restart(self):
        out, calls = self.start("recovers")
        self.assertIn("trying once more", out)
        self.assertIn("carried on", out)
        self.assertEqual(calls.count("wsl --terminate BawtHub"), 2)
        self.assertEqual(calls.count("start-task"), 2)

    def test_a_linux_that_never_answers_stops_with_what_to_do(self):
        for mode in ("dead", "error"):
            with self.subTest(mode=mode):
                out, calls = self.start(mode)
                self.assertIn("stopped: ", out)
                self.assertIn("Restart this PC", out)
                self.assertNotIn("carried on", out)
                self.assertEqual(calls.count("start-task"), 2)

    def test_a_sign_in_start_goes_on_only_with_ordinary_rights(self):
        for rights, starts, goes_on in (
            (("ORDINARY",), 1, True),
            (("ADMIN", "ORDINARY"), 2, True),
            (("ADMIN", "ADMIN"), 2, False),
            (("", ""), 2, False),  # couldn't be read
        ):
            with self.subTest(rights=rights):
                out, calls = self.start("fine", "Interactive", rights)
                self.assertEqual("carried on" in out, goes_on, out)
                self.assertEqual("stopped: " in out, not goes_on, out)
                self.assertEqual(calls.count("start-task"), starts)

    def test_the_rights_are_read_through_wsl(self):
        measure = re.findall(r"(?ms)^  \$measure = @'\n(.*?)\n'@", self.STEP)[0]
        for says, code, want in (
            ("Medium Mandatory Level S-1-16-8192", 0, "ORDINARY\n"),
            ("High Mandatory Level S-1-16-12288", 0, "ADMIN\n"),
            ("S-1-16-8192", 1, ""),
            ("", 0, ""),
        ):
            with (
                self.subTest(says=says, code=code),
                tempfile.TemporaryDirectory() as tmp,
            ):
                system = Path(tmp) / "c/Windows/System32"
                system.mkdir(parents=True)
                (system / "whoami.exe").write_text("")
                init = Path(tmp) / "init"
                init.write_text(
                    f'#!/bin/sh\n[ "$1 $3" = "{system}/whoami.exe /groups" ] || exit 9\n'
                    f"echo '{says}'\nexit {code}\n"
                )
                init.chmod(0o755)
                script = measure.replace("/run/WSL/1_interop", str(init))
                script = script.replace("/mnt/", f"{tmp}/")
                script = script.replace(" /init ", f" {init} ")
                done = subprocess.run(
                    [BASH, "-c", script], capture_output=True, text=True, timeout=30
                )
                self.assertEqual(done.stdout, want, done.stderr)


class WindowsRestartForWslTests(unittest.TestCase):
    """TASK-5036: a PC that never had WSL is asked to restart, and carries on."""

    PS1 = (DEPLOY / "install.ps1").read_text()

    def test_no_line_assigns_over_a_parameter(self):
        # Names ignore case: `$resume = "text"` threw on the -Resume switch.
        head = self.PS1[self.PS1.index("\nparam(") :]
        head = head[: head.index(")\n")]
        names = re.findall(r"\](?:\$)(\w+)", head)
        self.assertIn("Resume", names)
        text = "|".join(name for name in names if f"[switch]${name}" in head)
        self.assertEqual(
            re.findall(rf"(?im)^\s*\$(?:{text})\s*=\s*[\"'].*", self.PS1), []
        )

    @unittest.skipUnless(shutil.which("pwsh"), "needs PowerShell (pwsh)")
    def test_wsl_waiting_for_a_restart_is_not_ready(self):
        part = self.PS1[self.PS1.index("function Test-Wsl2Runs {") :]
        part = part[: part.index("function Test-Distro {")]
        for status, service, want in (
            ("$true", "'vmcompute'", "True"),
            ("$true", "$null", "False"),  # wsl --status passes before the restart
            ("$false", "'vmcompute'", "False"),
        ):
            done = subprocess.run(
                [
                    "pwsh",
                    "-NoProfile",
                    "-Command",
                    f"function Test-WslReady {{ {status} }}\n"
                    f"function Get-Service {{ {service} }}\n{part}Test-Wsl2Runs",
                ],
                capture_output=True,
                text=True,
                timeout=60,
                env={**os.environ, "DOTNET_SYSTEM_GLOBALIZATION_INVARIANT": "1"},
            )
            self.assertEqual(done.stdout.strip(), want, done.stderr)

    def run_steps(self, start: str, end: str, setup: str) -> str:
        part = self.PS1[self.PS1.index(start) :]
        part = part[: part.index(end)]
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        script = Path(tmp.name) / "step.ps1"
        script.write_text(
            "$ErrorActionPreference = 'Stop'\n"
            "$SelfUrl = 'https://example.com/install.ps1'\n"
            "$ReasonFile = '/nonexistent/reason'; $Me = 'PC\\sam'\n"
            "$Quiet = $false; $Update = $false\n"
            'function Say([string]$Text) { Write-Output "say: $Text" }\n'
            "function Stop-Install([string]$Message) "
            '{ Write-Host "stopped: $Message"; exit 1 }\n'
            f"{setup}\n{part}\nWrite-Output 'carried on'\n"
        )
        done = subprocess.run(
            ["pwsh", "-NoProfile", "-File", str(script)],
            capture_output=True,
            text=True,
            timeout=60,
            env={**os.environ, "DOTNET_SYSTEM_GLOBALIZATION_INVARIANT": "1"},
        )
        self.assertEqual(done.stderr, "")
        return done.stdout

    @unittest.skipUnless(shutil.which("pwsh"), "needs PowerShell (pwsh)")
    def test_one_restart_is_asked_for_then_it_stops_with_what_to_do(self):
        for resume, ready, wanted, unwanted in (
            ("$false", "$false", ["armed", "restarting"], ["stopped", "carried on"]),
            ("$true", "$false", ["stopped: WSL is still"], ["armed", "restarting"]),
            ("$true", "$true", ["carried on"], ["armed", "restarting", "stopped"]),
        ):
            with self.subTest(resume=resume, ready=ready):
                out = self.run_steps(
                    "# ── 4. WSL 2",
                    "# ── 5. Settings",
                    f"$Resume = {resume}; $Elevated = $true; $wslReady = $false\n"
                    "function wsl.exe { 'done' }\n"
                    "function Test-VirtualizationError { $false }\n"
                    f"function Test-Wsl2Runs {{ {ready} }}\n"
                    "function Set-ItemProperty { Write-Host 'armed' }\n"
                    "function Read-Host { 'y' }\n"
                    "function Restart-Computer { Write-Host 'restarting' }",
                )
                for text in wanted:
                    self.assertIn(text, out)
                for text in unwanted:
                    self.assertNotIn(text, out)

    @unittest.skipUnless(shutil.which("pwsh"), "needs PowerShell (pwsh)")
    def test_the_administrator_window_knows_it_is_resuming(self):
        for resume in ("$true", "$false"):
            with self.subTest(resume=resume):
                out = self.run_steps(
                    "# ── 3. Administrator",
                    "# ── 4. WSL 2",
                    f"$Resume = {resume}\n"
                    "function Test-Admin { $false }\n"
                    "function Get-ScriptFile { 'install.ps1' }\n"
                    "function Remove-Item { }\n"
                    "function Read-Host { }\n"
                    "function Start-Process { [CmdletBinding()] "
                    "param($FilePath, $Verb, $ArgumentList, [switch]$Wait, "
                    "[switch]$PassThru)\n"
                    '  Write-Host "args: $ArgumentList"; @{ ExitCode = 3 } }',
                )
                self.assertIn("args: ", out)
                self.assertEqual("-Resume" in out, resume == "$true")


class WindowsStartupTaskTests(unittest.TestCase):
    """TASK-3820: BawtHub comes back after a Windows sign-out ends WSL."""

    PS1 = (DEPLOY / "install.ps1").read_text()
    INSTALL = (DEPLOY / "install.sh").read_text()

    def refresh(
        self,
        *,
        wsl: bool = True,
        exit_code: int = 0,
        failures: int = 99,
        bundle: str = "",
        listed: bool = True,
        says: str = "",
    ):
        """Run install.sh's refresh_windows_side against a stand-in PowerShell.

        It ends with exit_code the first `failures` times, then works. Like WSL's
        own channel, it refuses a call made from a folder that isn't Windows'.
        """
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        (root / "deploy").mkdir()
        (root / "deploy/install.ps1").write_text(self.PS1)
        if bundle:
            (root / "bundle").mkdir()
            (root / "bundle/install.ps1").write_text(bundle)
            (root / "bundle/SHA256SUMS").write_text(
                f"{'0' * 64}  {'' if listed else 'old '}install.ps1\n"
            )
        if wsl:
            (root / "marker").touch()
        shell = root / "powershell.exe"
        shell.write_bytes(b"MZ\x90\x00")
        shell.chmod(0o755)
        # As on some real PCs, Linux can't run a Windows program itself; WSL's
        # /init does, given its path and then its command line.
        init = root / "init"
        init.write_text(
            f'#!/bin/sh\n[ "$1 $2" = "{shell} {shell}" ] || exit 9\nshift 2\n'
            f'[ "$(pwd -P)" = "$(cd "{root}" && pwd -P)" ] || {{ echo "Invalid argument"; exit 1; }}\n'
            f'printf "%s\\n" "$WSL_INTEROP" "$@" > "{root}/call"\ncat > "{root}/stdin"\n'
            f'printf "%s\\r\\n" "{says}"\n'
            f'echo x >> "{root}/tries"\n[ $(wc -l < "{root}/tries") -gt {failures} ] || exit {exit_code}\n'
        )
        init.chmod(0o755)
        found = re.search(r"(?ms)^refresh_windows_side\(\) \{\n.*?^\}\n", self.INSTALL)
        assert found
        function = found[0].replace("/etc/bawthub-wsl", str(root / "marker"))
        function = function.replace(" /init ", f" {init} ")
        function = re.sub(r"/mnt/c/\S+powershell\.exe", str(shell), function)
        result = subprocess.run(
            [
                BASH,
                "-c",
                f'set -Eeuo pipefail\nlog() {{ echo "$*"; }}\nsleep() {{ :; }}\nPORTS_PUBLIC=0\nALWAYS_RUNNING=0\n{function}\nrefresh_windows_side\necho "$PORTS_PUBLIC" > "$TEMP_DIR/public"\necho "$ALWAYS_RUNNING" > "$TEMP_DIR/always"',
            ],
            env={
                **os.environ,
                "DIR": str(root),
                "BUNDLE": str(root / "bundle") if bundle else "",
                "TEMP_DIR": str(root),
                "LOG_FILE": str(root / "log"),
            },
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        call = root / "call"
        tries = root / "tries"
        self.tries = len(tries.read_text().splitlines()) if tries.exists() else 0
        if call.exists():
            self.ports_public = (root / "public").read_text().strip() == "1"
            self.always_running = (root / "always").read_text().strip() == "1"
            self.sent = base64.b64decode((root / "stdin").read_bytes()).decode()
        return result.stdout, call.read_text().splitlines() if call.exists() else None

    def test_the_task_starts_again_every_minute_and_never_twice(self):
        self.assertIn("-RepetitionInterval (New-TimeSpan -Minutes 1)", self.PS1)
        self.assertIn("-MultipleInstances IgnoreNew", self.PS1)
        # One definition, used by the install and by updates.
        self.assertEqual(self.PS1.count(" Register-ScheduledTask "), 1)

    def test_an_update_upgrades_the_task_as_the_account_that_started_wsl(self):
        output, call = self.refresh()
        self.assertEqual(output, "")
        assert call
        self.assertEqual(call[0], "/run/WSL/1_interop")
        script = base64.b64decode(call[-1]).decode("utf-16-le")
        block = re.search(r"(?ms)^# >>> startup-task.*?^# <<< startup-task", self.PS1)
        assert block
        self.assertIn(block[0], script)
        self.assertLess(
            script.index("Test-StartupTask $task"), script.rindex("Set-StartupTask")
        )
        self.assertIn("'Disabled'", script)
        self.assertLess(len(call[-1]), 30000)  # Windows caps a command line at 32,767

    def test_the_ports_open_on_private_networks_only(self):
        """TASK-4887: the rule used to cover every network, public Wi-Fi included."""
        self.assertIn("$RuleProfiles = @('Domain', 'Private')", self.PS1)
        # However the rule is made or changed, it names those networks.
        rules = re.findall(
            r"(?m)^ .*(?:New|Set)-NetFirewallHyperVRule -Name.*", self.PS1
        )
        self.assertEqual(len(rules), 2)
        for rule in rules:
            self.assertIn("-Profiles $RuleProfiles", rule)

    def test_an_update_limits_an_older_firewall_rule(self):
        _, call = self.refresh()
        assert call
        script = base64.b64decode(call[-1]).decode("utf-16-le")
        change = script.index(
            "Set-NetFirewallHyperVRule -Name $RuleName -Profiles $RuleProfiles"
        )
        # A home network Windows calls public would lose its phones.
        self.assertLess(script.index("if (Test-PublicNetwork)"), change)
        # The task part ends the script early when it has nothing to do.
        self.assertLess(change, script.index("{ exit 0 }"))

    def test_an_update_that_leaves_the_ports_open_says_so(self):
        """What Windows prints when it leaves the rule reaches the closing note."""
        _, call = self.refresh()
        assert call
        self.assertFalse(self.ports_public)
        script = base64.b64decode(call[-1]).decode("utf-16-le")
        left = re.search(r"if \(Test-PublicNetwork\) \{ '([^']+)' \}", script)
        assert left
        self.refresh(exit_code=0, says=left[1])
        self.assertTrue(self.ports_public)

    def test_an_update_says_what_running_with_nobody_signed_in_allows(self):
        """TASK-5087: it never switches the task, only says how to."""
        _, call = self.refresh()
        assert call
        self.assertFalse(self.always_running)
        script = base64.b64decode(call[-1]).decode("utf-16-le")
        said = re.search(r"if \(Test-AlwaysRunning \$task\) \{ '([^']+)' \}", script)
        assert said
        # A task that needs no other change is reported too.
        self.assertLess(said.start(), script.index("if (Test-StartupTask $task)"))
        self.refresh(exit_code=0, says=said[1])
        self.assertTrue(self.always_running)
        found = re.search(r"(?ms)^  if \(\( ALWAYS_RUNNING && .*?^  fi\n", self.INSTALL)
        assert found
        for always, first, shown in ((1, 0, True), (1, 1, False), (0, 0, False)):
            with self.subTest(always=always, first=first):
                note = subprocess.run(
                    [
                        BASH,
                        "-c",
                        f"set -Eeuo pipefail\nALWAYS_RUNNING={always}; FIRST_INSTALL={first}\n{found[0]}",
                    ],
                    capture_output=True,
                    text=True,
                    check=True,
                ).stdout
                self.assertEqual("computer access off" in note, shown)
                self.assertEqual("-Yes -SignInOnly\n" in note, shown)

    def test_an_update_looks_again_when_a_busy_start_reads_unhealthy(self):
        """Switching the startup mode restarts every service at once."""
        found = re.search(
            r"(?ms)^compose_up_wait\(\) \{\n.*?^\}\n",
            (DEPLOY / "bootstrap.sh").read_text(),
        )
        assert found
        for first, failures, tries, ok in (
            (0, 1, 2, True),
            (0, 9, 2, False),
            (1, 1, 1, False),
        ):
            with self.subTest(first=first, failures=failures):
                run = subprocess.run(
                    [
                        BASH,
                        "-c",
                        "set -Eeuo pipefail\nlog() { :; }\nsleep() { :; }\nn=$(mktemp)\n"
                        'compose() { echo x >> "$n"; '
                        f"(( $(wc -l < \"$n\") > {failures} )) || {{ echo 'container a-1 is unhealthy' >&2; return 1; }}; }}\n"
                        f'{found[0]}\nif compose_up_wait a; then echo ok; fi\nwc -l < "$n"; rm -f "$n"',
                    ],
                    env={**os.environ, "BAWTHUB_FIRST_INSTALL": str(first)},
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertEqual("ok" in run.stdout.split(), ok)
                self.assertEqual(run.stdout.split()[-1], str(tries))

    def test_the_installer_and_docs_say_what_always_running_allows(self):
        docs = (DEPLOY.parent / "docs/INSTALL.md").read_text()
        for text in (self.PS1.replace("''", "'"), docs):
            self.assertRegex(
                text,
                r"Any program you run on this PC could then get administrator rights through BawtHub's Linux system,",
            )
            self.assertIn("even with computer access off", text)
        # An update's notice, in the window that closes and the one that stays.
        done = self.PS1[self.PS1.index("function Show-Done") :]
        done = done[: done.index("\n}\n")]
        self.assertIn("if ($taskNobody -and $installed -and -not $Elevated)", done)
        for text in (done.replace("''", "'"), self.INSTALL):
            self.assertIn(
                "Any program you run on this PC can get administrator rights through BawtHub's Linux system, even with",
                text,
            )
            self.assertIn("-Yes -SignInOnly", text)

    def test_an_update_replaces_the_saved_uninstaller_before_the_task(self):
        """Its older copy would erase BawtHub but leave the repeating task."""
        _, call = self.refresh()
        self.assertEqual(self.sent, self.PS1)
        assert call
        script = base64.b64decode(call[-1]).decode("utf-16-le")
        self.assertIn(f"-ne {len(self.PS1.encode())})", script)
        self.assertIn('Move-Item "$saved.new" $saved -Force', script)
        self.assertLess(
            script.index("Move-Item"), script.index("$task = Get-ScheduledTask")
        )
        # The verified release folder's stamped copy wins over the source's.
        stamped = self.PS1.replace("$ReleaseTag = ''", "$ReleaseTag = 'v1.2.3'")
        self.refresh(bundle=stamped)
        self.assertEqual(self.sent, stamped)
        # Unless the checksums never covered it: then nothing verified it.
        self.refresh(bundle=stamped, listed=False)
        self.assertEqual(self.sent, self.PS1)

    def test_a_failed_upgrade_says_what_to_do_and_does_not_fail_the_update(self):
        output, _ = self.refresh(exit_code=1)
        self.assertIn("run the Windows install line again", output)
        self.assertEqual(self.tries, 5)

    def test_a_windows_side_too_busy_to_answer_is_tried_again(self):
        """Seen after a real update: WSL gave up on Windows after 10 seconds."""
        output, _ = self.refresh(exit_code=1, failures=2)
        self.assertEqual((output, self.tries), ("", 3))
        self.assertEqual(self.sent, self.PS1)  # sent whole again, not half read
        # One that used up its own time limit is not repeated.
        output, _ = self.refresh(exit_code=124)
        self.assertEqual(self.tries, 1)
        self.assertIn("run the Windows install line again", output)

    def test_nothing_runs_outside_the_windows_install(self):
        self.assertEqual(self.refresh(wsl=False), ("", None))

    def test_the_windows_browser_opens_where_linux_cannot_run_windows_programs(self):
        found = re.search(r"(?ms)^open_in_browser\(\) \{\n.*?^\}\n", self.INSTALL)
        assert found
        for level, opened in (("8192", True), ("12288", False)):
            with self.subTest(level=level), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                for name in ("whoami.exe", "rundll32.exe"):
                    (root / name).write_bytes(b"MZ\x90\x00")
                    (root / name).chmod(0o755)
                init = root / "init"
                init.write_text(
                    '#!/bin/sh\n[ "$1" = "$2" ] || exit 9\ncase "$1" in\n'
                    f'*/whoami.exe) echo "S-1-16-{level}" ;;\n'
                    f'*/rundll32.exe) echo "$4" > "{root}/opened" ;;\nesac\n'
                )
                init.chmod(0o755)
                function = (
                    found[0]
                    .replace("/mnt/c/Windows/System32", str(root))
                    .replace("/init ", f"{init} ")
                )
                done = subprocess.run(
                    [
                        BASH,
                        "-c",
                        "set -Eeuo pipefail\nuname() { echo Linux; }\nTTY_AVAILABLE=1\n"
                        f"{function}\nopen_in_browser http://localhost:3000",
                    ],
                    env={
                        "PATH": os.environ["PATH"],
                        "WSL_INTEROP": "/run/WSL/9_interop",
                    },
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                self.assertEqual(done.returncode == 0, opened, done.stderr)
                self.assertEqual((root / "opened").exists(), opened)
                if opened:
                    self.assertEqual(
                        (root / "opened").read_text(), "http://localhost:3000\n"
                    )


class WindowsStartupModeTests(unittest.TestCase):
    """TASK-5087: BawtHub starts with ordinary Windows rights unless asked."""

    PS1 = (DEPLOY / "install.ps1").read_text()

    @unittest.skipUnless(shutil.which("pwsh"), "needs PowerShell (pwsh)")
    def test_the_mode_changes_only_when_asked(self):
        block = self.PS1[self.PS1.index("function Test-AlwaysRunning") :]
        block = block[: block.index("# Whether a task (or none)")]
        for existing, flag, want in (
            ("$null", "", "Interactive Limited"),
            ("$null", "$AlwaysRunning = $true", "S4U Highest"),
            ("'S4U'", "", "S4U Highest"),
            ("'Interactive'", "", "Interactive Limited"),
            ("'S4U'", "$SignInOnly = $true", "Interactive Limited"),
            ("'Interactive'", "$AlwaysRunning = $true", "S4U Highest"),
        ):
            with self.subTest(existing=existing, flag=flag):
                script = (
                    f"$ErrorActionPreference = 'Stop'; $was = {existing}; {flag}\n"
                    "function Get-ScheduledTask { [CmdletBinding()] param($TaskName)\n"
                    "  if ($was) { @{ Principal = @{ LogonType = $was } } } }\n"
                    "function New-ScheduledTaskAction { 1 }\n"
                    "function New-ScheduledTaskTrigger { 1 }\n"
                    "function New-ScheduledTaskSettingsSet { 1 }\n"
                    "function New-ScheduledTaskPrincipal { param($UserId, $LogonType, $RunLevel)\n"
                    '  "$LogonType $RunLevel" }\n'
                    "function Register-ScheduledTask { param($TaskName, $Description, $Action,\n"
                    "  $Trigger, $Principal, $Settings, [switch]$Force) Write-Host $Principal }\n"
                    f"{block}\nSet-StartupTask\n"
                )
                done = subprocess.run(
                    ["pwsh", "-NoProfile", "-Command", script],
                    capture_output=True,
                    text=True,
                    timeout=60,
                    env={**os.environ, "DOTNET_SYSTEM_GLOBALIZATION_INVARIANT": "1"},
                )
                self.assertEqual(done.stdout.strip(), want, done.stderr)


class WindowsMemoryTimerTests(unittest.TestCase):
    """TASK-3673: Linux's unused file cache goes back to Windows."""

    INSTALL = (DEPLOY / "install.sh").read_text()

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.unit = self.root / "bawthub-free-cache"
        (self.root / "marker").touch()
        bin_dir = self.root / "bin"
        bin_dir.mkdir()
        for name, body in {
            "sudo": '[ ! -e "$ROOT/no-sudo" ] || exit 1\n[ "$1" = -n ] || exit 9\nshift\nexec "$@"',
            "systemctl": 'echo "$*" >> "$ROOT/calls"',
        }.items():
            (bin_dir / name).write_text(f"#!/bin/sh\n{body}\n")
            (bin_dir / name).chmod(0o755)

    def run_step(self, name: str) -> tuple[str, list[str]]:
        found = re.search(
            r"(?ms)^WSL_CACHE_UNIT=.*?^remove_wsl_cache_timer\(\) \{\n.*?^\}\n",
            self.INSTALL,
        )
        assert found
        code = found[0].replace("/etc/bawthub-wsl", str(self.root / "marker"))
        code = code.replace("/etc/systemd/system/bawthub-free-cache", str(self.unit))
        calls = self.root / "calls"
        calls.unlink(missing_ok=True)
        result = subprocess.run(
            [BASH, "-c", f'set -Eeuo pipefail\nlog() {{ echo "$*"; }}\n{code}\n{name}'],
            env={
                **os.environ,
                "ROOT": str(self.root),
                "PATH": f"{self.root / 'bin'}:{os.environ['PATH']}",
                "LOG_FILE": str(self.root / "log"),
            },
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout, calls.read_text().splitlines() if calls.exists() else []

    def files(self) -> list[Path]:
        return sorted(self.root.glob("bawthub-free-cache.*"))

    def test_it_is_added_once_and_uninstall_removes_it(self):
        output, calls = self.run_step("free_wsl_cache")
        self.assertEqual(output, "")
        self.assertIn("enable bawthub-free-cache.timer", calls)
        self.assertIn("restart bawthub-free-cache.timer", calls)
        self.assertEqual(len(self.files()), 2)
        # Every update runs it again: a working timer is left alone.
        _, calls = self.run_step("free_wsl_cache")
        self.assertEqual([c for c in calls if not c.startswith("is-")], [])
        # One from an older release is replaced.
        self.unit.with_suffix(".timer").write_text("old\n")
        _, calls = self.run_step("free_wsl_cache")
        self.assertIn("restart bawthub-free-cache.timer", calls)
        output, calls = self.run_step("remove_wsl_cache_timer")
        self.assertEqual((output, self.files()), ("", []))
        self.assertIn("disable --now bawthub-free-cache.timer", calls)
        self.assertEqual(self.run_step("remove_wsl_cache_timer"), ("", []))

    def test_only_a_large_file_cache_is_dropped(self):
        self.run_step("free_wsl_cache")
        service = self.unit.with_suffix(".service").read_text()
        found = re.search(r"(?m)^ExecCondition=\S+ '(.*)' /proc/meminfo$", service)
        assert found
        for active, inactive, shared, status in (
            (1500000, 1500000, 0, 0),
            (500000, 500000, 0, 1),
            # Shared memory is in Cached but can't be dropped.
            (500000, 500000, 9000000, 1),
        ):
            meminfo = (
                f"Cached: {active + inactive + shared} kB\nActive(anon): 9000000 kB\n"
                f"Active(file): {active} kB\nInactive(file): {inactive} kB\nShmem: {shared} kB\n"
            )
            done = subprocess.run(
                ["awk", found[1].replace("$$", "$")], input=meminfo, text=True
            )
            self.assertEqual(done.returncode, status)

    def test_a_failure_says_so_and_does_not_fail_the_update(self):
        (self.root / "no-sudo").touch()
        output, _ = self.run_step("free_wsl_cache")
        self.assertIn("run the Windows install line again", output)

    def test_nothing_runs_outside_the_windows_install(self):
        (self.root / "marker").unlink()
        self.assertEqual(self.run_step("free_wsl_cache"), ("", []))
        self.assertEqual(self.files(), [])


if __name__ == "__main__":
    unittest.main()
