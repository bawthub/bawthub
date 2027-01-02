#!/usr/bin/env bash
# bootstrap.sh — idempotent bawthub tenant installer.
#
# Turns any Docker host into a working bawthub from one manifest (tenant.env).
# Reproduces the inst1 snowflake as a repeatable run. See deploy/README.md.
#
#   cp tenant.env.example tenant.env   # fill it in
#   ./bootstrap.sh [up|update [--pins FILE]|houses [--apply]|config|down|verify|paths|dev-reload|import-vault]
#
# Doors that reuse this core: local (now), cloud-init (place tenant.env + call
# this), tofu (provision box -> call this). The seam is: manifest path + this
# entrypoint. Keep both stable.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_DIR="$HERE/compose"
MANIFEST="${TENANT_ENV:-$HERE/tenant.env}"
ACTION="${1:-up}"
RUN_STARTED="$(date +%s)"
# Read from the caller's environment only, before the manifest is sourced: a
# release bundle's installer sets it for one run (see resolve_published_images).
IMAGE_MIRROR="${BAWTHUB_IMAGE_MIRROR:-}"

die() { [[ -z "${HEARTBEAT_PID:-}" ]] || kill -KILL "$HEARTBEAT_PID" 2>/dev/null || true; echo "bootstrap: $*" >&2; exit 1; }
log() { echo "bootstrap: $*" >&2; }
# macOS ships bash 3.2, which has no case-conversion expansions (bash 4+).
lowercase() { printf '%s' "$1" | LC_ALL=C tr '[:upper:]' '[:lower:]'; }

case "$ACTION" in
  up|update|houses)
    python3 -I -c 'import fcntl, json, sys; sys.exit(sys.version_info < (3, 9))' >/dev/null 2>&1 || \
      die "Install Python 3.9 or newer on the Docker host (check 'python3 --version'). Setup needs it to reconcile agent workers."
    ;;
esac

# ── Bridge SSH identity (dev mode only) ────────────────────────────────────
# Agent bridges (claude-code/codex) run as containers that mount a
# host dir at /home/bridge/.ssh. On a fresh tenant that dir is empty, so the
# agents have no identity and cannot SSH to their own host for deploys/ops —
# this is the gap that stranded the inst1 bridge.
#
# Because bootstrap runs ON the host, it wires BOTH ends: generate a dedicated
# keypair here, then authorize it for a dedicated agent user (not the installer). The
# dev overlay mounts $BRIDGE_SSH_KEY_DIR read-only into each bridge. Idempotent:
# reuses an existing key and never double-appends the authorization line.
# ── Agent host user + opt-in host Docker (TASK-2102) ─────────────────────
# Shape shared with echo (TASK-2101): Docker access goes through sudo only, so
# deleting $DOCKER_SUDOERS revokes it. The wrapper keeps `docker` transparent.
DOCKER_SUDOERS=/etc/sudoers.d/50-docker-via-sudo
DOCKER_WRAPPER=/usr/local/bin/docker
docker_wrapper_body() {
  cat <<'EOF'
#!/bin/bash
# docker via sudo (bawthub TASK-2101/2102); revoke = rm /etc/sudoers.d/50-docker-via-sudo
[ "$(id -u)" = 0 ] && exec /usr/bin/docker "$@"
[ -w /var/run/docker.sock ] && exec /usr/bin/docker "$@"
# sudo drops the caller's env; keep it so compose interpolation, DOCKER_CONFIG
# and `-e NAME` passthrough behave as without sudo (needs SETENV in sudoers).
keep=$(compgen -e | grep -vxE 'PATH|SUDO_.*|LD_.*|BASH_FUNC_.*' | paste -sd, -)
exec /usr/bin/sudo -n ${keep:+--preserve-env="$keep"} /usr/bin/docker "$@"
EOF
}

provision_agent_user() {
  local user="$1" pub="$2"
  if [[ "$user" == "$(id -un)" ]]; then
    log "bridge ssh: WARNING BRIDGE_SSH_USER=$user is the installing user; agents get everything $user has"
    local ak="$HOME/.ssh/authorized_keys"
    mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"; touch "$ak"; chmod 600 "$ak"
    grep -qF "$pub" "$ak" || printf '%s\n' "$pub" >> "$ak"
    return 0
  fi
  if ! id "$user" >/dev/null 2>&1; then
    log "bridge ssh: creating agent user $user (no docker group; sudo may ask for your password)"
    sudo useradd --create-home --shell /bin/bash "$user" || die "bridge ssh: could not create agent user $user (needs sudo); set BRIDGE_SSH=0 to skip"
  fi
  if id -nG "$user" | tr ' ' '\n' | grep -qx docker; then
    log "bridge ssh: WARNING $user is in the docker group (root-equivalent); remove it: sudo gpasswd -d $user docker"
  fi
  local home; home="$(getent passwd "$user" | cut -d: -f6)"
  sudo install -d -m 700 -o "$user" -g "$user" "$home/.ssh" || die "bridge ssh: cannot create $home/.ssh"
  if sudo grep -qsF "$pub" "$home/.ssh/authorized_keys"; then
    log "bridge ssh: pubkey already authorized for $user"
  else
    printf '%s\n' "$pub" | sudo tee -a "$home/.ssh/authorized_keys" >/dev/null || die "bridge ssh: cannot authorize key for $user"
    log "bridge ssh: authorized pubkey for $user on $(hostname)"
  fi
  sudo chown "$user:$user" "$home/.ssh/authorized_keys" && sudo chmod 600 "$home/.ssh/authorized_keys" || die "bridge ssh: cannot set permissions on $user's authorized_keys"
  provision_agent_access "$user"
  provision_agent_docker "$user"
}

# The agent user may read the BawtHub checkout and the dev source, never write
# them: the installing user holds Docker and runs git and bootstrap.sh there, so
# agent-writable files or .git hooks would hand the agent that privilege.
# Write work belongs in the agent's own clone. Secrets stay owner-only.
provision_agent_access() {
  local user="$1" dir d ahome
  ahome="$(getent passwd "$user" | cut -d: -f6)"
  local repo; repo="$(cd "$HERE/.." && pwd)"
  for dir in "$repo" "${DEV_SOURCE_DIR:-}"; do
    [[ -n "$dir" && -d "$dir" ]] || continue
    d="$dir"
    while [[ "$d" == "$HOME"/* || "$d" == "$HOME" ]]; do  # traverse only, no listing
      [[ -O "$d" ]] && chmod o+x "$d"
      [[ "$d" == "$HOME" ]] && break
      d="$(dirname "$d")"
    done
    if sudo -u "$user" test -x "$dir"; then :; else
      log "bridge ssh: WARNING $user cannot reach $dir; grant it traverse access by hand"
    fi
    if ! sudo -u "$user" HOME="$ahome" git config --global --get-all safe.directory 2>/dev/null | grep -qxF "$dir"; then
      sudo -u "$user" HOME="$ahome" git config --global --add safe.directory "$dir" || \
        die "bridge ssh: cannot set git safe.directory for $user"
    fi
  done
  log "bridge ssh: $user can read $repo${DEV_SOURCE_DIR:+ and $DEV_SOURCE_DIR} (write work goes in its own clone)"
}

provision_agent_docker() {
  local user="$1" line="$1 ALL=(root) NOPASSWD:SETENV: /usr/bin/docker"
  if [[ "${AGENT_HOST_DOCKER:-0}" != "1" ]]; then
    if sudo grep -qsxF "$line" "$DOCKER_SUDOERS"; then
      log "agent docker: AGENT_HOST_DOCKER is off but $DOCKER_SUDOERS still grants $user; delete that line to revoke"
    else
      log "agent docker: off (agents cannot run Docker on this host; set AGENT_HOST_DOCKER=1 to allow)"
    fi
    return 0
  fi
  {
    echo "bootstrap: ─────────────────────────────────────────────────────────"
    echo "bootstrap: WARNING AGENT_HOST_DOCKER=1 lets the AI agents run any docker"
    echo "bootstrap: command on this host as root via sudo. Docker access is full"
    echo "bootstrap: root: an agent can mount the host filesystem, read every"
    echo "bootstrap: secret and change any container. Revoke at any time:"
    echo "bootstrap:   sudo rm $DOCKER_SUDOERS"
    echo "bootstrap: ─────────────────────────────────────────────────────────"
  } >&2
  local tmp; tmp="$(mktemp)"
  sudo cat "$DOCKER_SUDOERS" 2>/dev/null | grep -vxF "$line" > "$tmp" || true
  echo "$line" >> "$tmp"
  sudo visudo -cqf "$tmp" || { rm -f "$tmp"; die "agent docker: generated sudoers failed visudo"; }
  sudo install -m 0440 -o root -g root "$tmp" "$DOCKER_SUDOERS" || { rm -f "$tmp"; die "agent docker: cannot install $DOCKER_SUDOERS"; }; rm -f "$tmp"
  docker_wrapper_body > "${tmp}.w"
  if ! sudo cmp -s "${tmp}.w" "$DOCKER_WRAPPER"; then
    [[ -e "$DOCKER_WRAPPER" ]] && ! sudo grep -q 'bawthub TASK-2101/2102' "$DOCKER_WRAPPER" && \
      { rm -f "${tmp}.w"; die "agent docker: $DOCKER_WRAPPER exists and is not ours; move it aside and re-run"; }
    sudo install -m 0755 -o root -g root "${tmp}.w" "$DOCKER_WRAPPER" || die "agent docker: cannot install $DOCKER_WRAPPER"
  fi
  rm -f "${tmp}.w"
  log "agent docker: granted $user docker via $DOCKER_SUDOERS (wrapper $DOCKER_WRAPPER)"
}

provision_bridge_ssh() {
  [[ "$MODE" == "dev" ]] || return 0            # prod tenants have no bridges
  if [[ "${BRIDGE_SSH:-1}" == "0" ]]; then
    log "bridge ssh: disabled (BRIDGE_SSH=0) — bridges will have no host identity"
    return 0
  fi
  local dir="$BRIDGE_SSH_KEY_DIR" key="$BRIDGE_SSH_KEY_DIR/id_ecdsa" old_key="$BRIDGE_SSH_KEY_DIR/id_ed25519"
  mkdir -p "$dir"; chmod 700 "$dir"
  if [[ ! -f "$key" ]]; then
    log "bridge ssh: generating dedicated ECDSA P-384 keypair → $key"
    ssh-keygen -t ecdsa -b 384 -N '' -C "bawthub-bridge@$(hostname)" -f "$key" >/dev/null
  else
    log "bridge ssh: reusing existing key → $key"
  fi
  chmod 600 "$key"; chmod 644 "$key.pub"
  local pub; pub="$(cat "$key.pub")"
  # Client config lives INSIDE the key dir as `config` — ssh reads ~/.ssh/config
  # automatically, so mounting this one dir gives the bridge key + config + trust
  # in a single mount (no separate /etc/ssh/ssh_config mount needed). accept-new
  # trusts a host on first connect but still rejects a CHANGED key (safer than
  # StrictHostKeyChecking=no). User defaults to whoever ran bootstrap — the same
  # account the pubkey was just authorized on, i.e. the self-host SSH target.
  # The key is authorized on a dedicated agent user, never on the installing
  # user: that user is usually in the docker group, which is root on the host.
  local ssh_user="${BRIDGE_SSH_USER:-${AGENT_USER:-bawthub-agent}}"
  provision_agent_user "$ssh_user" "$pub"
  # An install made before TASK-5097 has an Ed25519 key too. ssh offers both, so
  # its line leaves this computer only once the new key signs in by itself.
  local old_pub="" ak
  [[ ! -f "$old_key.pub" ]] || old_pub="$(awk 'NR == 1 { print $2 }' "$old_key.pub")"
  if [[ -n "$old_pub" ]]; then
    if ssh -F none -n -i "$key" -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o ConnectTimeout=10 \
        -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null "$ssh_user@127.0.0.1" true >/dev/null 2>&1; then
      ak="$(getent passwd "$ssh_user" | cut -d: -f6)/.ssh/authorized_keys"
      sudo sed -i "\\|$old_pub|d" "$ak" || log "bridge ssh: WARNING could not remove the previous key from $ak"
    else
      log "bridge ssh: the new key could not sign in as $ssh_user here, so the previous one stays authorized"
    fi
    log "bridge ssh: authorize the key below on the other computers the agents use, then delete $old_key and $old_key.pub"
  fi
  if [[ ! -f "$dir/config" ]]; then
    cat > "$dir/config" <<EOF
# Generated by bootstrap.sh (provision_bridge_ssh). Safe to edit; not regenerated
# once present. Delete to regenerate on the next \`up\`.
Host host.docker.internal ${BRIDGE_SSH_HOST_ALIASES:-}
    User ${ssh_user}
Host *
    StrictHostKeyChecking accept-new
    UserKnownHostsFile ~/.ssh/known_hosts
    LogLevel ERROR
EOF
    chmod 600 "$dir/config"
    log "bridge ssh: wrote client config → $dir/config (accept-new, user=$ssh_user)"
  elif grep -qE "^[[:space:]]+User $(id -un)\$" "$dir/config" && [[ "$ssh_user" != "$(id -un)" ]]; then
    # Migration: older installs pointed the bridge at the installing user.
    sed -i.bak -E "s/^([[:space:]]+User) $(id -un)\$/\1 ${ssh_user}/" "$dir/config"
    log "bridge ssh: client config now targets $ssh_user (was $(id -un); backup $dir/config.bak)"
  else
    log "bridge ssh: reusing existing client config → $dir/config"
  fi
  # Migration: remove the old self-authorization from the installing user,
  # including a legacy BRIDGE_SSH_AUTHORIZED_KEYS location.
  local old_ak
  for old_ak in "$HOME/.ssh/authorized_keys" ${BRIDGE_SSH_AUTHORIZED_KEYS:+"$BRIDGE_SSH_AUTHORIZED_KEYS"}; do
    [[ "$ssh_user" != "$(id -un)" && -f "$old_ak" ]] && grep -qF "$pub" "$old_ak" || continue
    cp -p "$old_ak" "$old_ak.bawthub-bak" || die "bridge ssh: cannot back up $old_ak"
    grep -vF "$pub" "$old_ak.bawthub-bak" > "$old_ak" || [[ $? == 1 ]] || die "bridge ssh: cannot rewrite $old_ak"
    log "bridge ssh: removed the bridge key from $old_ak (backup $old_ak.bawthub-bak)"
  done
  log "bridge ssh: mount contract → \$BRIDGE_SSH_KEY_DIR:/home/bridge/.ssh:ro (dev overlay wires this — TASK-372)"
  {
    echo "bootstrap: ─────────────────────────────────────────────────────────"
    echo "bootstrap: bridge PUBLIC key — install on any OTHER host the agents"
    echo "bootstrap: must reach (echo, LAN peers, GitHub deploy keys):"
    echo "$pub"
    echo "bootstrap: ─────────────────────────────────────────────────────────"
  } >&2
  # NOTE: this authorizes the bridge on the LOCAL host only. Reaching the host
  # from inside the container still needs host-key trust on first connect — the
  # dev overlay's ssh_config (accept-new) or a seeded known_hosts handles that.
}

# ── The bots' own host, full control (TASK-2895) ──────────────────────────
# The agent bridge's SSH key (ECDSA P-384, generated in the bridge-ssh
# volume on start) is authorized on the installing user, who runs Docker,
# and the host is registered verified in Settings > Host access, so every bot
# can `ssh bawthub-host-N docker ps` from its first conversation. Host keys are
# read from /etc/ssh here on the host, not trusted on first use. HOST_ACCESS=0
# (installer: --host-access off, or Change settings) skips it and removes the
# key on a rerun; also revoke in Settings > Host access or by deleting the key line from
# ~/.ssh/authorized_keys. Never fails the install: a gap is reported.
HOST_ACCESS_LABEL="This computer"
HOST_ACCESS_KEY_DIR=/etc/ssh
# Under WSL, port 22 on the Windows side usually belongs to Windows OpenSSH
# (with mirrored networking it even answers on the distro's 127.0.0.1:22), and
# host.docker.internal reaches Windows. So the distro's own sshd listens on a
# port of its own, which WSL forwards to Windows, and the bots dial that.
HOST_ACCESS_PORT=22
grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null && HOST_ACCESS_PORT=2222
host_access_sshd_up() { (exec 3<>"/dev/tcp/127.0.0.1/$HOST_ACCESS_PORT") 2>/dev/null; }
host_access_wsl_sshd() {
  local conf=/etc/ssh/sshd_config.d/bawthub-wsl.conf
  [[ "$HOST_ACCESS_PORT" != 22 ]] || return 0
  command -v sshd >/dev/null 2>&1 || [[ -x /usr/sbin/sshd ]] || return 0
  if ! grep -qx "Port $HOST_ACCESS_PORT" "$conf" 2>/dev/null; then
    # An explicit Port replaces the implicit 22, so keep 22 when this distro's
    # own sshd already listens there (Windows listeners don't show in its ss).
    local keep22=""
    if sudo ss -ltnpH 'sport = :22' 2>/dev/null | grep -qE '"(sshd|systemd)"'; then keep22=$'Port 22\n'; fi  # systemd = socket-activated ssh
    step "Opening port $HOST_ACCESS_PORT for them, as Windows keeps port 22; you may be asked for your password"
    printf '# BawtHub: bots reach this WSL distro here; Windows OpenSSH keeps 22.\n%sPort %s\n' "$keep22" "$HOST_ACCESS_PORT" | \
      sudo tee "$conf" >/dev/null || return 0
  fi
  if [[ -d /run/systemd/system ]]; then
    # Ubuntu's socket-activated ssh takes its port from sshd_config on reload.
    sudo systemctl daemon-reload >/dev/null 2>&1 || true
    sudo systemctl enable ssh >/dev/null 2>&1 || true
    sudo systemctl restart ssh.socket >/dev/null 2>&1 || true
    sudo systemctl restart ssh >/dev/null 2>&1 || true
  else
    sudo service ssh restart >/dev/null 2>&1 || true
    log "host access: WARNING WSL is running without systemd, so the SSH server won't start by itself after WSL restarts; add [boot] systemd=true to /etc/wsl.conf"
  fi
  sleep 1
}

# Linux, and Windows with Docker Engine inside WSL: a model server on this
# computer listens on 127.0.0.1, which containers can't reach, and WSL refuses
# to reuse a port Windows holds. So systemd relays each usual port from Docker's
# private address (what host.docker.internal is here; not the network) on a port
# of its own. Ports match RELAY_PORTS in llm-bawt providers/ollama.py. On Linux
# they are the user's own units, so neither an install nor an update started
# from Settings needs a password; install.sh remove_host_setup removes them.
SYSTEMD_UNIT_DIR=/etc/systemd/system
local_model_relays() {
  local proxy=/usr/lib/systemd/systemd-socket-proxyd addr pair name port relay unit new service
  local dir="$SYSTEMD_UNIT_DIR" as=(sudo) ctl=(sudo systemctl)
  [[ "$(uname -s)" == Linux ]] || return 0
  # Docker Desktop forwards to the computer's localhost by itself.
  case "$(docker info --format '{{.OperatingSystem}}' 2>/dev/null || true)" in *"Docker Desktop"*) return 0 ;; esac
  addr="$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}' 2>/dev/null || true)"
  if ! grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; then
    dir="$HOME/.config/systemd/user"; as=(env); ctl=(systemctl --user)
  fi
  if [[ ! -d /run/systemd/system || ! -x "$proxy" || ! "$addr" =~ ^[0-9.]+$ ]] || ! "${ctl[@]}" show-environment >/dev/null 2>&1; then
    log "local models: WARNING no relay to Ollama or llama.cpp on this computer (needs systemd)"; return 0
  fi
  "${as[@]}" mkdir -p "$dir" || return 1
  for pair in ollama:11434:21434 llama-cpp:8080:28080; do
    IFS=: read -r name port relay <<< "$pair"
    unit="bawthub-$name-relay"
    # FreeBind: the socket starts at boot, before Docker creates the address.
    new="$(printf '[Unit]\nDescription=BawtHub: containers reach %s on this PC\n[Socket]\nListenStream=%s:%s\nFreeBind=yes\n[Install]\nWantedBy=sockets.target' "$name" "$addr" "$relay")"
    service="$(printf '[Service]\nExecStart=%s --exit-idle-time=5min 127.0.0.1:%s' "$proxy" "$port")"
    if [[ "$(cat "$dir/$unit.socket" 2>/dev/null)" != "$new" || "$(cat "$dir/$unit.service" 2>/dev/null)" != "$service" ]]; then
      # Stopped first and the socket written last, so a rerun repairs a run cut short.
      "${ctl[@]}" stop "$unit.socket" "$unit.service" >/dev/null 2>&1 || true
      printf '%s\n' "$service" | "${as[@]}" tee "$dir/$unit.service" >/dev/null && \
        printf '%s\n' "$new" | "${as[@]}" tee "$dir/$unit.socket" >/dev/null && \
        "${ctl[@]}" daemon-reload || return 1
    fi
    "${ctl[@]}" enable --now "$unit.socket" >/dev/null 2>&1 || return 1
  done
  # The user's own units start at boot only with lingering on.
  [[ "${as[0]}" != env ]] || loginctl enable-linger "$(id -un)" >/dev/null 2>&1 || \
    log "local models: WARNING the relay stops while you are logged out (loginctl enable-linger)"
}

# The key in one of the bridge's .pub files (id_ecdsa, or id_ed25519 from before
# TASK-5097), without type and comment; empty when it has none.
bot_key() {
  compose exec -T -u bridge agent-bridge cat "/home/bridge/.ssh/$1.pub" 2>/dev/null </dev/null | awk 'NR == 1 { print $2 }' || true
}

# Takes one key's lines out of authorized_keys; fails when it isn't there.
deauthorize_key() {
  local keys="$HOME/.ssh/authorized_keys"
  [[ -n "$1" && -f "$keys" ]] && grep -qF -- "$1" "$keys" || return 1
  { grep -vF -- "$1" "$keys" || true; } > "$keys.bawthub-tmp"
  cat "$keys.bawthub-tmp" > "$keys"; rm -f "$keys.bawthub-tmp"
}

# HOST_ACCESS=0 on a rerun takes the bots' keys back out of authorized_keys.
revoke_host_access() {
  local name removed=0
  for name in id_ecdsa id_ed25519; do
    ! deauthorize_key "$(bot_key "$name")" || removed=1
  done
  if (( removed )); then log "host access: off; removed the bots' key from $HOME/.ssh/authorized_keys"
  else log "host access: off (HOST_ACCESS=0)"; fi
}

# The host key to pin: the first kind the SSH server here offers, read from its
# file (not trusted from the network). Ed25519 only when there is no other.
host_access_hostkey() {
  local offered kind key first=""
  offered="$(ssh-keyscan -T 5 -p "$HOST_ACCESS_PORT" -t rsa,ecdsa,ed25519 127.0.0.1 2>/dev/null | awk '{print $2" "$3}' || true)"
  for kind in rsa ecdsa ed25519; do
    key="$(awk 'NR == 1 {print $1" "$2}' "$HOST_ACCESS_KEY_DIR/ssh_host_${kind}_key.pub" 2>/dev/null || true)"
    [[ -n "$key" ]] || continue
    if grep -qxF -- "$key" <<< "$offered"; then printf '%s' "$key"; return 0; fi
    first="${first:-$key}"
  done
  printf '%s' "$first"
}

# Whether BawtHub lets its bots use the login below: on, off, or unknown. With no
# saved choice it is on, except before the first bot: creating that saves "off"
# (llm_bawt.computer_access.lock_if_new).
computer_access_state() {
  local state
  state="$(compose exec -T app python -c '
from sqlalchemy import text
from llm_bawt import computer_access
from llm_bawt.runtime_settings import RuntimeSettingsStore
from llm_bawt.utils.config import Config
with RuntimeSettingsStore(Config()).engine.connect() as conn:
    access = computer_access.read(conn)
    new = access["changed_at"] is None and not conn.execute(text(
        "SELECT EXISTS (SELECT 1 FROM bot_profiles) OR EXISTS (SELECT 1 FROM messages)")).scalar_one()
print("on" if access["allowed"] and not new else "off")
' 2>/dev/null </dev/null | tail -n 1)" || state=""
  case "$state" in on|off) printf '%s' "$state" ;; *) printf unknown ;; esac
}

provision_host_access() {
  [[ "${HOST_ACCESS:-1}" == "0" ]] && { revoke_host_access; return 0; }
  local me pub="" hostkey docker_dir rc_file alias host_id reg out state
  me="$(id -un)"
  state="$(computer_access_state)"
  log "@computer-access $state"  # for the installer's closing text
  # Steps show in the installer; plain log lines only reach its log file.
  case "$state" in
    on) step "Letting your bots run commands and Docker on this computer as $me (--host-access off keeps them out)" ;;
    off) step "Preparing a login on this computer for your bots; they can't use it until you allow it in BawtHub (--host-access off leaves it out)" ;;
    *) step "Preparing a login on this computer for your bots; they can use it only while BawtHub allows it (--host-access off leaves it out)" ;;
  esac
  if [[ "$(uname -s)" == Darwin ]]; then
    if ! host_access_sshd_up; then
      step "Turning on Remote Login for them; macOS may ask for your password"
      sudo systemsetup -f -setremotelogin on >/dev/null 2>&1 || \
        sudo launchctl bootstrap system /System/Library/LaunchDaemons/ssh.plist >/dev/null 2>&1 || true
      sleep 2
    fi
    if dscl . -read /Groups/com.apple.access_ssh >/dev/null 2>&1 && \
       ! dseditgroup -o checkmember -m "$me" com.apple.access_ssh >/dev/null 2>&1; then
      sudo dseditgroup -o edit -a "$me" -t user com.apple.access_ssh >/dev/null 2>&1 || \
        log "host access: WARNING Remote Login is limited to other users; add $me in System Settings > General > Sharing > Remote Login"
    fi
  elif ! host_access_sshd_up && command -v apt-get >/dev/null 2>&1; then
    step "Installing the SSH server they use; you may be asked for your password"
    sudo apt-get install -y openssh-server >/dev/null 2>&1 || true
  fi
  host_access_sshd_up || host_access_wsl_sshd
  if ! host_access_sshd_up; then
    if [[ "$(uname -s)" == Darwin ]]; then
      log "host access: WARNING Remote Login is off; turn it on in System Settings > General > Sharing, then rerun this installer"
    else
      log "host access: WARNING no SSH server on port $HOST_ACCESS_PORT; install and start openssh-server, then rerun this installer"
    fi
    return 0
  fi
  hostkey="$(host_access_hostkey)"
  [[ -n "$hostkey" ]] || { log "host access: WARNING no SSH host key in $HOST_ACCESS_KEY_DIR; skipped"; return 0; }
  for _ in $(seq 1 30); do
    pub="$(bot_key id_ecdsa)"
    [[ -z "$pub" ]] || break
    sleep 2
  done
  [[ -n "$pub" ]] || { log "host access: WARNING the agent bridge has no SSH key yet; rerun this installer"; return 0; }
  mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"; touch "$HOME/.ssh/authorized_keys"; chmod 600 "$HOME/.ssh/authorized_keys"
  if ! grep -qF -- "$pub" "$HOME/.ssh/authorized_keys"; then
    # A last line without a newline must end first, or both keys break.
    [[ -z "$(tail -c 1 "$HOME/.ssh/authorized_keys")" ]] || echo >> "$HOME/.ssh/authorized_keys"
    printf 'ecdsa-sha2-nistp384 %s bawthub-bots\n' "$pub" >> "$HOME/.ssh/authorized_keys"
    log "host access: authorized the bots' key for $me on $(hostname)"
  fi
  # Non-interactive ssh gets a minimal PATH; put Docker's directory on it.
  # The PATH lives in our own file, rewritten each run so it follows Docker;
  # the user's rc only ever gets one appended line sourcing it (never
  # rewritten). zsh reads ~/.zshenv for every ssh command; a .bashrc with an
  # interactive-only guard may skip it, which the docker check below reports.
  docker_dir="$(dirname "$(command -v docker)")"
  local path_file="$HOME/.config/bawthub/ssh-path.sh" source_line
  source_line='[ -r "$HOME/.config/bawthub/ssh-path.sh" ] && . "$HOME/.config/bawthub/ssh-path.sh"  # bawthub host access'
  case ":/usr/bin:/bin:/usr/sbin:/sbin:" in
    *":$docker_dir:"*) rm -f "$path_file" ;;
    *)
      case "$(basename "${SHELL:-}")" in zsh) rc_file="$HOME/.zshenv" ;; *) rc_file="$HOME/.bashrc" ;; esac
      mkdir -p "$(dirname "$path_file")" && \
        printf 'case ":$PATH:" in *":%s:"*) ;; *) export PATH="%s:$PATH" ;; esac\n' "$docker_dir" "$docker_dir" > "$path_file" || \
        log "host access: WARNING could not write $path_file"
      if ! grep -qF "$source_line" "$rc_file" 2>/dev/null; then
        if printf '\n%s\n' "$source_line" >> "$rc_file"; then log "host access: $rc_file now puts $docker_dir on the PATH for ssh commands"
        else log "host access: WARNING could not append to $rc_file"; fi
      fi ;;
  esac
  reg="$(printf '{"label": "%s", "host": "host.docker.internal", "port": %s, "login_user": "%s", "host_keys": ["%s"]}' \
    "$HOST_ACCESS_LABEL" "$HOST_ACCESS_PORT" "$me" "$hostkey" | compose exec -T app python -m llm_bawt.ops.host_access_local register 2>&1)" || \
    { log "host access: WARNING could not register this host: $reg"; return 0; }
  host_id="$(grep -o '"host_id": [0-9]*' <<< "$reg" | grep -o '[0-9]*$' || true)"
  [[ -n "$host_id" ]] || { log "host access: WARNING unexpected registration reply: $reg"; return 0; }
  alias="bawthub-host-$host_id"
  # Signs in with the new settings before saving them. Saved settings that still
  # name the key from before TASK-5097 are replaced only when that login works.
  out="$(printf '%s' "$reg" | compose exec -T -u bridge agent-bridge python -c '
import json, pathlib, subprocess, sys, tempfile
r = json.load(sys.stdin)
saved = pathlib.Path(r["trust_dir"], r["stem"] + ".conf")
with tempfile.TemporaryDirectory() as tmp:
    conf, known = pathlib.Path(tmp, "conf"), pathlib.Path(tmp, "known_hosts")
    conf.write_text(r["conf"])
    known.write_text(r["known_hosts"])
    login = subprocess.run(["ssh", "-n", "-F", str(conf), "-o", f"UserKnownHostsFile={known}", "-o", "BatchMode=yes",
                            "-o", "ConnectTimeout=10", r["alias"], sys.argv[1]], capture_output=True, text=True)
if "HA_LOGIN_OK" not in login.stdout and saved.exists() and "id_ed25519" in saved.read_text():
    print("HA_OLD_KEY_STAYS")
elif subprocess.run(["sh", "-c", r["install_script"], "sh", r["trust_dir"], r["known_hosts"], r["stem"], r["conf"]],
                    capture_output=True).returncode:
    print("HA_NOT_SAVED")
print(login.stdout + login.stderr)
' 'echo HA_LOGIN_OK; ids="$(docker ps -q)" && echo "HA_DOCKER_OK $(printf "%s\n" "$ids" | grep -c . || true)"' 2>&1 || true)"
  case "$out" in
    *HA_OLD_KEY_STAYS*)
      compose exec -T app python -m llm_bawt.ops.host_access_local failed --host-id "$host_id" --reason new_key_login_failed >/dev/null 2>&1 || true
      log "host access: WARNING the bots' new key could not sign in, so they keep using their previous one; rerun this installer to try again: $(tail -1 <<< "$out")"; return 0 ;;
    *HA_NOT_SAVED*) log "host access: WARNING could not write the bots' ssh settings"; return 0 ;;
    *HA_LOGIN_OK*) ! deauthorize_key "$(bot_key id_ed25519)" || log "host access: the bots' new key works; removed their previous one from $HOME/.ssh/authorized_keys" ;;
  esac
  if [[ "$out" == *HA_DOCKER_OK* ]]; then
    out="$(grep HA_DOCKER_OK <<< "$out")"
    compose exec -T app python -m llm_bawt.ops.host_access_local verified --host-id "$host_id" >/dev/null 2>&1 || \
      log "host access: WARNING the check passed but could not be recorded in Settings > Host access"
    log "host access: the bots' login works and can run Docker on this host as $me (ssh $alias; ${out##*HA_DOCKER_OK } containers)"
  else
    local reason=ssh_failed
    case "$out" in *"Connection refused"*) reason=connection_refused ;; *"Permission denied"*) reason=key_refused ;;
      *"timed out"*) reason=timeout ;; *"not found"*) reason=ssh_failed ;; esac
    compose exec -T app python -m llm_bawt.ops.host_access_local failed --host-id "$host_id" --reason "$reason" >/dev/null 2>&1 || true
    log "host access: WARNING the bots could not run docker over ssh ($reason): $(tail -1 <<< "$out")"
  fi
}

# ── Retired pgcrypto vault (TASK-1477) ────────────────────────────────────
# Older tenants kept provider keys in vault.secrets (pgp_sym_encrypt) under a
# separate BAWTHUB_MASTER_KEY. The product now has ONE root, LLM_BAWT_SECRET_KEY,
# and one encrypted store (the app's CredentialStore). bootstrap no longer
# generates a master key or creates the vault. An existing vault is copied into
# the store by the one-shot `import-vault` action, which runs the app image's
# `python -m llm_bawt.vault_import`. NON-DESTRUCTIVE: the vault table and the
# master key file are never modified or deleted here; dropping them is a
# separate, irreversible operator decision made after a recorded backup.
VAULT_KEY_MOUNT=/run/bawthub-vault/master-key

import_vault() {
  local kf="$BAWTHUB_MASTER_KEY_FILE"
  if [[ ! -f "$kf" && -n "${BAWTHUB_MASTER_KEY:-}" ]]; then
    # Restoring a tenant from a pinned key: the importer reads a file only.
    store_secret "$BAWTHUB_MASTER_KEY" "$kf"
    log "import-vault: stored the master key from the environment → $kf (0600)"
  fi
  if [[ ! -f "$kf" ]]; then
    log "import-vault: no legacy vault master key at $kf; nothing to import"
    return 0
  fi
  [[ -s "$kf" ]] || die "import-vault: the master key file is empty ($kf); restore it from backup"
  [[ -n "${LLM_BAWT_SECRET_KEY:-}" ]] || \
    die "import-vault: this tenant has no app secret key yet (run ./bootstrap.sh up first)"
  if [[ "$EXTERNAL_DB" != "1" ]]; then
    log "starting local PostgreSQL (if stopped)…"
    compose up -d --wait postgres || die "local PostgreSQL did not become healthy"
  fi
  compose run --rm --no-deps -T app python -c 'import llm_bawt.vault_import' >/dev/null 2>&1 || \
    die "import-vault: the app image has no llm_bawt.vault_import; pin a newer APP_IMAGE_REF"
  log "import-vault: importing mapped vault names into the credential store (names and outcomes only)…"
  # The key reaches the one-shot only as a read-only file mount, never argv/env.
  # It is 0600 and its owner's, so this skips the entrypoint that drops root.
  compose run --rm --no-deps -T --entrypoint python -v "$kf:$VAULT_KEY_MOUNT:ro" \
    -e "BAWTHUB_MASTER_KEY_FILE=$VAULT_KEY_MOUNT" \
    app -m llm_bawt.vault_import || \
    die "import-vault: incomplete (a name failed, or two aliases hold different keys: outcome conflict); nothing was overwritten or deleted. Fix the cause (for a conflict, remove the wrong alias from the vault or connect the provider in the app) and rerun ./bootstrap.sh import-vault"
  log "import-vault: done. The vault table and $kf are left in place."
}

# ── Agent-runtime secrets (TASK-1293) ─────────────────────────────────────
# Two generate-or-reuse values, kept in the tenant secrets directory (0600):
#   LLM_BAWT_SECRET_KEY        Fernet key encrypting the app's CredentialStore
#                              (OAuth bundles, API keys). Losing it makes every
#                              stored provider credential unreadable.
#   BRIDGE_CLAUDE_TOKEN_SECRET shared secret gating the app's /v1/providers/*/token
#                              brokers; app and agent-bridge get the same value.
# The bridge never holds provider credentials; it reads them per request.

# load_secret NAME FILE: a manifest/env value must match an existing file; the
# file wins when no value is given. Never writes (config/down/verify are read-only).
load_secret() {
  local name="$1" file="$2" value="${!1:-}"
  if [[ -f "$file" ]]; then
    [[ -z "$value" || "$value" == "$(< "$file")" ]] || \
      die "$name differs from the existing value at $file; refusing to start"
    printf -v "$name" '%s' "$(< "$file")"
  fi
  export "${name?}"
}

store_secret() { # $1=value $2=file
  ( umask 077; mkdir -p "$(dirname "$2")"; printf '%s' "$1" > "$2" )
  chmod 600 "$2" 2>/dev/null || true
}

FERNET_KEY_RE='^[A-Za-z0-9_-]{43}=$'
# The app's token brokers skip authentication when this secret is empty, so an
# empty or short value must never reach compose. Generated values are 64 hex.
BRIDGE_TOKEN_RE='^[A-Za-z0-9_-]{32,}$'

# require_secret_format NAME REGEX FILE WHAT: once a value exists (supplied or
# stored), it must be well-formed. A zero-byte or truncated file from an
# interrupted write or restore fails closed instead of starting the stack.
require_secret_format() {
  local name="$1" re="$2" file="$3" what="$4" value="${!1:-}"
  [[ -f "$file" || -n "$value" ]] || return 0
  [[ "$value" =~ $re ]] || \
    die "$name is empty or malformed (from ${file} or the environment); expected $what. Restore it from backup; refusing to start"
}

provision_bridge_token_secret() {
  local file="$BRIDGE_CLAUDE_TOKEN_SECRET_FILE"
  if [[ -f "$file" ]]; then
    require_secret_format BRIDGE_CLAUDE_TOKEN_SECRET "$BRIDGE_TOKEN_RE" "$file" "32+ chars of [A-Za-z0-9_-]"
    log "bridge token secret: reusing existing secret ($file)"
    return 0
  fi
  if [[ -z "${BRIDGE_CLAUDE_TOKEN_SECRET:-}" ]]; then
    BRIDGE_CLAUDE_TOKEN_SECRET="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    log "bridge token secret: GENERATED → $file (0600)"
  else
    log "bridge token secret: using value from environment"
  fi
  require_secret_format BRIDGE_CLAUDE_TOKEN_SECRET "$BRIDGE_TOKEN_RE" "$file" "32+ chars of [A-Za-z0-9_-]"
  store_secret "$BRIDGE_CLAUDE_TOKEN_SECRET" "$file"
  export BRIDGE_CLAUDE_TOKEN_SECRET
}

# An app that started before this key was provisioned generated its own into
# the app-config volume (~/.config/llm-bawt/secret.key) and encrypted stored
# credentials with it. Adopt that key instead of minting one, or every stored
# credential is orphaned. A key that disagrees with the volume's is refused.
provision_app_secret_key() {
  local file="$LLM_BAWT_SECRET_KEY_FILE" volume_key rc=0
  volume_key="$(compose run --rm --no-deps -T --entrypoint sh app -c \
    'f=/root/.config/llm-bawt/secret.key; [ -f "$f" ] || exit 3; cat "$f"')" || rc=$?
  volume_key="${volume_key//[$'\r\n ']/}"
  case "$rc" in
    0)
      [[ "$volume_key" =~ $FERNET_KEY_RE ]] || \
        die "app-config volume holds an unreadable secret.key; refusing to replace it (stored credentials depend on it)"
      if [[ -z "${LLM_BAWT_SECRET_KEY:-}" ]]; then
        LLM_BAWT_SECRET_KEY="$volume_key"
        log "app secret key: ADOPTED the existing key from the app-config volume → $file"
      elif [[ "$LLM_BAWT_SECRET_KEY" != "$volume_key" ]]; then
        # TASK-2917: an app that ran without the key (an older image started
        # with newer compose files) mints its own. Which key decrypts the
        # stored credentials cannot be told from here, so this stays a refusal
        # and names the recovery.
        die "LLM_BAWT_SECRET_KEY differs from the key in the app-config volume, which encrypted the stored credentials; refusing to start. If the volume's key was created by a failed start (its file is newer than $file), stop the app and move /root/.config/llm-bawt/secret.key aside in the app-config volume, then run this again"
      fi
      ;;
    3)
      if [[ -z "${LLM_BAWT_SECRET_KEY:-}" ]]; then
        LLM_BAWT_SECRET_KEY="$(head -c 32 /dev/urandom | base64 | tr '+/' '-_')"
        log "app secret key: GENERATED → $file (0600). This is the tenant's root secret: back it up with the database; losing it loses every stored provider credential."
      fi
      ;;
    *) die "could not read the app-config volume to check for an existing app secret key" ;;
  esac
  [[ "$LLM_BAWT_SECRET_KEY" =~ $FERNET_KEY_RE ]] || \
    die "LLM_BAWT_SECRET_KEY must be a urlsafe-base64 32-byte Fernet key (44 chars ending in '=')"
  if [[ -f "$file" ]]; then
    log "app secret key: reusing existing key ($file)"
  else
    store_secret "$LLM_BAWT_SECRET_KEY" "$file"
  fi
  export LLM_BAWT_SECRET_KEY
}

# ── 1. Load & validate manifest ────────────────────────────────────────────
[[ -f "$MANIFEST" ]] || die "manifest not found: $MANIFEST (cp deploy/tenant.env.example deploy/tenant.env)"
MANIFEST="$(cd "$(dirname "$MANIFEST")" && pwd -P)/$(basename "$MANIFEST")"
export TENANT_ENV="$MANIFEST" # Compose env_file and shell sourcing use the SAME file.
# The rules this script shares with the installer (reading pins, measuring
# Docker's disk) are written once, in the block install.sh marks for it. They
# read the manifest named by env_file.
# shellcheck disable=SC2034
env_file="$MANIFEST"
shared_rules="$(sed -n '/^# >>> shared with bootstrap.sh/,/^# <<< shared with bootstrap.sh/p' "$HERE/install.sh" 2>/dev/null || true)"
[[ "$shared_rules" == *'<<< shared with bootstrap.sh' ]] || die "$HERE/install.sh is missing or incomplete; restore this release's files"
eval "$shared_rules"
bash -n "$MANIFEST" || die "manifest has invalid shell syntax: $MANIFEST"
# Remember this manifest, so another installation's update cleanup keeps its
# images even while this one is down (TASK-3233).
if [[ -n "$KNOWN_MANIFESTS" && "$MANIFEST" != *$'\n'* ]] && ! grep -qxF "$MANIFEST" "$KNOWN_MANIFESTS" 2>/dev/null; then
  { mkdir -p "$(dirname "$KNOWN_MANIFESTS")" && printf '%s\n' "$MANIFEST" >> "$KNOWN_MANIFESTS"; } 2>/dev/null || true
fi

# ── update: repin to newer published images (TASK-1598) ────────────────────
# ./bootstrap.sh update --pins FILE
# Applies a plan of image pins, lines of `KEY FROM TO` (FROM `-` = key absent);
# `install.sh update` writes it (plan_update). Every FROM must equal the
# manifest's current value, so a pin edited since the plan refuses with
# nothing changed. Then: private backup, atomic rewrite, `up` (which ends with
# verify). If that fails the manifest is restored and `up` runs again.
# Stdout is one JSON receipt (also kept beside the backup) with the observed
# services, health and release. Exit: 0 current or updated; 3 the update
# failed and the previous pins recovered; 4 the update failed and recovery did
# not verify; 5 the update failed, the manifest was restored, and (with
# BAWTHUB_UPDATE_RECOVERY=caller) the caller starts the previous release; 1
# refused with nothing changed. Recovery restores image pins only: migrations
# the new release applied stay applied.
UPDATE_REF_RE='^[a-z0-9.-]+(:[0-9]+)?(/[a-z0-9._-]+)+(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$'
json_str() { # minimal JSON string escape for observed values
  local s="$1"
  s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; s="${s//$'\t'/ }"; s="${s//$'\n'/ }"; s="${s//$'\r'/ }"
  printf '"%s"' "$s"
}
update_project() {
  local name; name="$(manifest_value TENANT_NAME)"
  [[ -n "$name" ]] || name="$(manifest_value COMPOSE_PROJECT_NAME)"
  printf '%s' "${name:-bawthub}"
}
# What is actually running after the attempt: each project container's service,
# image reference and Docker health, plus the frontend's release identity.
update_observed() {
  local project svc image status health sep="" out="" port rel version sha
  project="$(update_project)"
  while IFS=$'\t' read -r svc image status; do
    [[ -n "$svc" ]] || continue
    case "$status" in
      *"(healthy)"*) health=healthy ;; *"(unhealthy)"*) health=unhealthy ;;
      *"(health: starting)"*) health=starting ;; Up*) health=running ;; *) health=down ;;
    esac
    out+="$sep{\"service\":$(json_str "$svc"),\"image\":$(json_str "$image"),\"health\":\"$health\"}"
    sep=","
  done < <(docker ps -a --filter "label=com.docker.compose.project=$project" \
    --format '{{.Label "com.docker.compose.service"}}{{"\t"}}{{.Image}}{{"\t"}}{{.Status}}' 2>/dev/null | sort)
  port="$(manifest_value FRONTEND_PORT)"; port="${port:-3000}"
  rel="$(curl -fsS --max-time 5 "http://localhost:${port}/api/health" 2>/dev/null | tr -d '\n')" || rel=""
  version="$(grep -o '"version":"[^"]*"' <<<"$rel" | head -1 | cut -d'"' -f4)" || version=""
  sha="$(grep -o '"sourceSha":"[^"]*"' <<<"$rel" | head -1 | cut -d'"' -f4)" || sha=""
  printf '"services":[%s],"release":{"version":%s,"source_sha":%s}' "$out" "$(json_str "$version")" "$(json_str "$sha")"
}
# TASK-2917: an app image that starts without its key (one older than the
# compose files that hand it the key, say) mints its own secret.key into the
# app-config volume, and every later start refuses the mismatch. The update
# notes whether the volume held a key before it started. A key that appeared
# during a failed attempt encrypted nothing the previous release uses, so it
# is moved aside (kept in the volume) before recovery starts.
update_key_probe() { # [app image, default the manifest's]; prints present, absent or unknown
  local project vol image="${1:-}" found
  project="$(update_project)"
  vol="${project}_app-config"
  # Absent only on positive evidence: a failed lookup is unknown, never absent.
  found="$(docker volume ls -q --filter "name=^${vol}\$" 2>/dev/null)" || { echo unknown; return 0; }
  [[ -n "$found" ]] || { echo absent; return 0; }
  [[ -n "$image" ]] || image="$(manifest_value APP_IMAGE_REF)"
  [[ -n "$image" ]] || { echo unknown; return 0; }
  docker run --rm --pull never --network none --entrypoint sh -v "$vol:/c:ro" "$image" \
    -c 'if [ -f /c/secret.key ]; then echo present; else echo absent; fi' 2>/dev/null || echo unknown
}
update_key_set_aside() { # reads upd_key_before and upd_stamp; never fails the caller
  [[ "${upd_key_before:-}" == absent && "$(update_key_probe)" == present ]] || return 0
  local project vol image ids aside="secret.key.failed-update-$upd_stamp"
  project="$(update_project)"
  vol="${project}_app-config"
  image="$(manifest_value APP_IMAGE_REF)"
  # Stop whatever still uses the volume, or a restarting app mints it again.
  if ! ids="$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "volume=$vol" 2>/dev/null)"; then
    log "update: could not list the containers using $vol; the key the failed attempt created stays in place"
    return 0
  fi
  if [[ -n "$ids" ]] && ! docker stop $ids >/dev/null 2>&1; then
    log "update: could not stop the containers using $vol; the key the failed attempt created stays in place"
    return 0
  fi
  if docker run --rm --pull never --network none --entrypoint sh -v "$vol:/c" "$image" \
      -c 'mv /c/secret.key "/c/$1"' sh "$aside" >/dev/null 2>&1; then
    log "update: the failed attempt created a new app secret key; moved it aside to $aside in $vol"
  else
    log "update: could not move aside the key the failed attempt created in $vol"
  fi
}
update_receipt() { # $1=outcome [$2=rollback result]; reads upd_* plan state
  local i sep="" pins="" observed='"services":[],"release":null'
  for i in "${!upd_keys[@]}"; do
    pins+="$sep{\"key\":\"${upd_keys[$i]}\",\"from\":$(json_str "${upd_from[$i]}"),\"to\":\"${upd_to[$i]}\"}"
    sep=","
  done
  [[ "$1" == current ]] || observed="$(update_observed)"
  local body
  # A rollback restores pins, never the database: `up` ran the new release's
  # migrations, so a rolled-back install runs old images on the newer schema.
  body="$(printf '{"schema":"bawthub.tenant-update/v1","outcome":"%s","rollback":%s,"migrations_reverted":false,"manifest":%s,"backup":%s,"pins":[%s],%s}' \
    "$1" "$( [[ -n "${2:-}" ]] && printf '"%s"' "$2" || printf null)" "$(json_str "$MANIFEST")" \
    "$(json_str "${upd_backup:-}")" "$pins" "$observed")"
  if [[ -n "${upd_dir:-}" && -d "$upd_dir" ]]; then
    ( umask 077; printf '%s\n' "$body" > "$upd_dir/receipt-$upd_stamp.json" )
  fi
  printf '%s\n' "$body"
}
# TASK-3233: an update pulls the new images beside the running ones, so a
# small disk could fill mid-pull (and then even the rollback could not write).
# The update checks for room first. Removing this tenant's older BawtHub images
# (pins found in the manifests earlier updates backed up) is opt-in with
# BAWTHUB_UPDATE_PRUNE=1: run by hand, bootstrap cannot see every installation
# on this computer (one never started by this bootstrap, down with no
# containers, may pin the same image and be unable to download it again), so
# without it the update only reports what could go. The installer asks for it.
# NAME@DIGEST of a BawtHub ref (ghcr.io or a release bundle's loopback copy).
upd_image_key() {
  [[ "$1" =~ ^(ghcr\.io|127\.0\.0\.1:[0-9]{1,5}|localhost:[0-9]{1,5})/bawthub/([a-z0-9._-]+)(:[A-Za-z0-9._-]+)?@(sha256:[0-9a-f]{64})$ ]] \
    && printf '%s@%s\n' "${BASH_REMATCH[2]}" "${BASH_REMATCH[4]}"
}
# BawtHub images here as "KEY ID REF" lines, loopback copies included.
upd_image_rows() {
  local repo digest id key
  while read -r repo digest id; do
    key="$(upd_image_key "$repo@$digest")" || continue
    printf '%s %s %s\n' "$key" "$id" "$repo@$digest"
  done < <(docker image ls --digests --no-trunc --format '{{.Repository}} {{.Digest}} {{.ID}}' 2>/dev/null || true)
}
# Is REF here, by name or as a bundle's loopback copy (as the child `up`
# resolves it)?
update_image_here() {
  local key
  docker image inspect "$1" >/dev/null 2>&1 && return 0
  key="$(upd_image_key "$1")" || return 1
  upd_image_rows | awk -v k="$key" '$1 == k { found = 1 } END { exit !found }'
}
# Images this tenant's earlier updates ran or tried (their manifest backups and
# receipts), and a bundle's loopback copies of them; one ref per line.
update_earlier_images() { # $1 = upd_image_rows
  local f refs
  refs="$({
    for f in "$upd_dir"/tenant.env.*; do [[ ! -f "$f" ]] || env_file="$f" manifest_images; done
    for f in "$upd_dir"/receipt-*.json; do [[ ! -f "$f" ]] || tr '"' '\n' < "$f"; done
  } | while IFS= read -r f; do upd_image_key "$f" >/dev/null && printf '%s\n' "$f"; done | sort -u)" || true
  {
    printf '%s\n' "$refs"
    while IFS= read -r f; do upd_image_key "$f" || true; done <<< "$refs" \
      | awk 'NR == FNR { old[$1] = 1; next } $1 in old { print $3 }' - <(printf '%s\n' "$1")
  } | sort -u
}
# Removes those images except the refs given (one per line), their loopback
# copies and any image they share. Without BAWTHUB_UPDATE_PRUNE=1 it only lists
# them; REPLY = how many it found.
update_prune_images() {
  local keep="$1" ref removed=0 found=0 f keys="" ids="" id rows
  # Every other installation's pins stay, even one that is stopped and down.
  while IFS= read -r f; do
    [[ "$f" -ef "$MANIFEST" ]] || keep+=$'\n'"$(env_file="$f" manifest_images)"
  done < <(known_manifests)
  # So does anything a container (running or stopped) still uses.
  while IFS= read -r ref; do
    [[ -z "$ref" ]] || keep+=$'\n'"$ref"
  done < <(docker ps -a --no-trunc --format '{{.Image}}' 2>/dev/null || true)
  rows="$(upd_image_rows)"
  while IFS= read -r ref; do
    [[ -n "$ref" ]] || continue
    id="$(docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null || true)"
    [[ -z "$id" ]] || ids+="$id"$'\n'
    f="$(upd_image_key "$ref" || true)"
    [[ -n "$f" ]] || continue
    keys+="$f"$'\n'
    ids+="$(awk -v k="$f" '$1 == k { print $2 }' <<< "$rows")"$'\n'
  done <<< "$keep"
  while IFS= read -r ref; do
    [[ -n "$ref" ]] || continue
    ! grep -qxF "$(upd_image_key "$ref")" <<< "$keys" || continue
    id="$(docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null)" || continue
    ! grep -qxF "$id" <<< "$ids" || continue
    found=$((found + 1))
    if [[ "${BAWTHUB_UPDATE_PRUNE:-}" != 1 ]]; then
      log "update: older image from an earlier release: $ref"
    elif docker image rm "$ref" >/dev/null 2>&1; then
      removed=$((removed + 1)); log "update: removed older image $ref"
    else
      log "update: kept $ref (in use)"
    fi
  done < <(update_earlier_images "$rows")
  (( removed == 0 )) || log "update: removed $removed image(s) from older BawtHub releases"
  REPLY="$found"
}
UPD_PRUNE_HINT="If no other BawtHub installation on this computer still uses them, run the update with BAWTHUB_UPDATE_PRUNE=1 to remove them."
# Before the manifest changes: is there room to download this update's images?
UPD_IMAGE_KIB=""
update_space_check() {
  local i missing="" need
  docker_storage
  if [[ -z "$DOCKER_FREE" ]]; then
    log "update: free space for Docker images is not visible from here; updating without a space check"
    return 0
  fi
  log "update: free space for Docker images: $(gib $((DOCKER_FREE * 1024))) in $DOCKER_ROOT"
  for i in "${!upd_keys[@]}"; do
    ! update_image_here "${upd_to[$i]}" || continue
    missing+="${upd_keys[$i]} ${upd_from[$i]:--} ${upd_to[$i]}"$'\n'
  done
  if [[ -z "$missing" ]]; then log "update: this update's images are already here"; return 0; fi
  need="$(printf '%s' "$missing" | python3 -I "$HERE/pull_progress.py" --estimate 2>/dev/null)" || need=""
  if [[ ! "$need" =~ ^[0-9]+$ ]]; then
    log "update: could not read this update's download size; updating without a space check"
    return 0
  fi
  need=$((need / 1024))
  log "update: this update needs about $(gib $((need * 1024))) for Docker images"
  UPD_IMAGE_KIB="$need"
  (( DOCKER_FREE < need )) || return 0
  local hint=""
  if [[ "${BAWTHUB_UPDATE_PRUNE:-}" == 1 ]]; then
    log "update: not enough room; removing this tenant's images from older BawtHub releases first"
  fi
  # Keep the running release and this update's targets.
  update_prune_images "$(manifest_images; printf '%s\n' "${upd_to[@]}")"
  if [[ "${BAWTHUB_UPDATE_PRUNE:-}" == 1 ]]; then
    docker_storage; DOCKER_FREE="${DOCKER_FREE:-0}"
    log "update: free space for Docker images now: $(gib $((DOCKER_FREE * 1024)))"
    (( DOCKER_FREE < need )) || return 0
  elif (( REPLY > 0 )); then
    hint=" This tenant's earlier releases left $REPLY older image(s), listed above. $UPD_PRUNE_HINT"
  fi
  die "update: needs about $(gib $((need * 1024))) free for Docker images and $DOCKER_ROOT has $(gib $((DOCKER_FREE * 1024))). Free up space there and run the update again.$hint Nothing changed; the current version keeps running."
}
# After a successful update: keep this release and the one it replaced.
update_prune_after() {
  update_prune_images "$(manifest_images; printf '%s\n' "${upd_from[@]}")"
  if [[ "${BAWTHUB_UPDATE_PRUNE:-}" != 1 ]] && (( REPLY > 0 )); then
    log "update: $REPLY older image(s) from this tenant's earlier releases remain. $UPD_PRUNE_HINT"
  fi
  docker_storage
  [[ -z "$DOCKER_FREE" ]] || log "update: free space for Docker images: $(gib $((DOCKER_FREE * 1024))) in $DOCKER_ROOT"
}
# One update at a time. A lock whose process is gone (a power cut, a kill) is
# taken over; one without a process id is from an older version, or was made
# this very moment, so it only counts as left behind after a few minutes.
take_update_lock() { # $1 = lock folder
  local pid
  if ! mkdir "$1" 2>/dev/null; then
    pid="$(cat "$1/pid" 2>/dev/null || true)"
    if [[ "$pid" =~ ^[0-9]+$ ]]; then
      case "$(ps -o command= -p "$pid" 2>/dev/null || true)" in *bootstrap.sh*) return 1 ;; esac
    else
      [[ -n "$(find "$1" -maxdepth 0 -mmin +5 2>/dev/null)" ]] || return 1
    fi
    log "update: clearing the lock an interrupted update left behind"
    rm -rf -- "$1"
    mkdir "$1" 2>/dev/null || return 1
  fi
  echo $$ > "$1/pid"
}
run_update() {
  local key from to cur i extra
  [[ $# == 3 && "$2" == "--pins" && -f "$3" ]] || \
    die "use: update --pins FILE (lines: KEY FROM TO). To update to the latest release, run $HERE/install.sh update"
  [[ "$(manifest_value IMAGE_SOURCE)" != "local" ]] || \
    die "update applies published pins; an IMAGE_SOURCE=local tenant repins with deploy/build-local.sh"
  upd_keys=(); upd_from=(); upd_to=()
  while read -r key from to extra; do
    [[ -z "$key" || "$key" == \#* ]] && continue
    [[ -n "$to" && -z "$extra" ]] || die "update: pins lines are KEY FROM TO: $key"
    [[ "$from" == "-" ]] && from=""
    upd_keys+=("$key"); upd_from+=("$from"); upd_to+=("$to")
  done < "$3"
  # Validate the whole plan before touching anything.
  for i in "${!upd_keys[@]}"; do
    key="${upd_keys[$i]}" from="${upd_from[$i]}" to="${upd_to[$i]}"
    [[ "$key" =~ ^${PIN_KEY_RE}$ ]] || die "update: not an image pin key: $key"
    ! unusual_pin "$key" || die "update: $MANIFEST sets $key other than as a plain KEY=value line; rewrite it as $key=value (no export), then run the update again. Nothing changed"
    [[ "$to" =~ $UPDATE_REF_RE ]] || die "update: $key target must be a digest-pinned image (repo@sha256:<64 hex>): $to"
    [[ -z "$from" || "$from" =~ ^[A-Za-z0-9._/:@-]+$ ]] || die "update: $key has an unexpected current value; fix the manifest first"
    for (( j=0; j<i; j++ )); do [[ "${upd_keys[$j]}" != "$key" ]] || die "update: $key listed twice"; done
  done
  if [[ ${#upd_keys[@]} == 0 ]]; then
    log "update: image pins already match; nothing to do"
    update_receipt current
    return 0
  fi
  # Every step below is guarded explicitly: nothing may be skipped silently.
  upd_dir="$(dirname "$MANIFEST")/.update"
  ( umask 077; mkdir -p "$upd_dir" ) || die "update: cannot create $upd_dir; nothing changed"
  take_update_lock "$upd_dir/lock" || die "update: another update holds $upd_dir/lock; wait for it to finish, then try again"
  upd_tmp="$MANIFEST.update-$$"
  upd_restore=""
  trap 'rm -f "$upd_tmp" ${upd_restore:+"$upd_restore"} 2>/dev/null; rm -rf -- "$upd_dir/lock" 2>/dev/null || true' EXIT
  # Check the plan against the manifest under the lock, so two updaters cannot
  # both accept the same current value.
  for i in "${!upd_keys[@]}"; do
    key="${upd_keys[$i]}" from="${upd_from[$i]}"
    cur="$(manifest_value "$key")"
    [[ "$cur" == "$from" ]] || die "update: $key changed since the plan (manifest has '${cur:-<absent>}', plan expects '${from:-<absent>}'); nothing changed"
  done
  update_space_check
  upd_stamp="$(date -u +%Y%m%dT%H%M%SZ)-$$"
  upd_key_image="$(manifest_value APP_IMAGE_REF)"
  upd_backup="$upd_dir/tenant.env.$upd_stamp"
  cp -p "$MANIFEST" "$upd_backup" || die "update: cannot back up the manifest to $upd_backup; nothing changed"
  chmod 600 "$upd_backup" || die "update: cannot restrict $upd_backup; nothing changed"
  # The restore copy is written now, while there is room: putting the manifest
  # back is then a rename, which still works if the pull fills the disk.
  upd_restore="$MANIFEST.restore-$$"
  cp -p "$upd_backup" "$upd_restore" || die "update: cannot stage $upd_restore; nothing changed"
  # Rewrite in a mode-preserving copy beside the manifest, then rename over it.
  local assigns=""
  cp -p "$MANIFEST" "$upd_tmp" || die "update: cannot write $upd_tmp; nothing changed"
  for i in "${!upd_keys[@]}"; do assigns+="${upd_keys[$i]}=${upd_to[$i]}"$'\n'; done
  UPD_ASSIGNS="$assigns" awk '
    BEGIN { n = split(ENVIRON["UPD_ASSIGNS"], a, "\n")
            for (i = 1; i <= n; i++) if (a[i] != "") { k = substr(a[i], 1, index(a[i], "=") - 1); want[k] = a[i]; order[++m] = k } }
    { k = $0; sub(/=.*/, "", k)
      if ((k in want) && $0 ~ /^[A-Z][A-Z0-9_]*=/) { print want[k]; seen[k] = 1; next }
      print }
    END { for (i = 1; i <= m; i++) if (!(order[i] in seen)) print want[order[i]] }
  ' "$MANIFEST" > "$upd_tmp" || die "update: cannot rewrite the manifest; nothing changed"
  bash -n "$upd_tmp" || die "update: rewritten manifest failed a syntax check; nothing changed"
  mv -f "$upd_tmp" "$MANIFEST" || die "update: cannot replace $MANIFEST; nothing changed"
  for i in "${!upd_keys[@]}"; do log "update: ${upd_keys[$i]} ${upd_from[$i]:-<absent>} -> ${upd_to[$i]}"; done
  # Child runs reload the rewritten manifest; their output goes to stderr so
  # stdout carries only the JSON receipt.
  # A bot in the way of the update, or no room for a copy of the databases, is
  # found before anything is downloaded.
  if ! BAWTHUB_UPDATE_IMAGE_KIB="$UPD_IMAGE_KIB" BAWTHUB_UPDATE_IMAGE_ROOT="${DOCKER_ROOT:-}" \
      TENANT_ENV="$MANIFEST" "$0" houses --check >&2; then
    mv -f "$upd_restore" "$MANIFEST" || die "update: could not restore the manifest; copy $upd_backup over $MANIFEST by hand"
    die "update: not started, see above. Nothing changed; the current version keeps running."
  fi
  upd_key_before="$(update_key_probe "$upd_key_image")"
  if TENANT_ENV="$MANIFEST" "$0" up >&2; then
    update_prune_after || true
    update_receipt updated
    return 0
  fi
  log "update: FAILED; restoring the previous manifest ($upd_backup) and starting it again"
  log "update: database migrations the new release applied are NOT reverted"
  if ! mv -f "$upd_restore" "$MANIFEST" && ! { cp -p "$upd_backup" "$upd_tmp" && mv -f "$upd_tmp" "$MANIFEST"; }; then
    log "update: could not restore the manifest; copy $upd_backup over $MANIFEST by hand, then run ./bootstrap.sh up"
    update_receipt update_failed recovery_failed
    return 4
  fi
  update_key_set_aside
  # TASK-2917: the installer replaced this release's source before the update,
  # so the previous pins must start with the previous source's compose files.
  # It restores that source and starts it itself; starting old images with the
  # new compose here would only fail (and the old app could mint a stray key).
  if [[ "${BAWTHUB_UPDATE_RECOVERY:-}" == caller ]]; then
    log "update: previous manifest restored; the caller restores the previous release and starts it"
    update_receipt update_failed manifest_restored
    return 5
  fi
  if BAWTHUB_GOING_BACK=1 TENANT_ENV="$MANIFEST" "$0" up >&2; then
    update_receipt update_failed recovered
    return 3
  fi
  log "update: the previous pins did not come back healthy either; inspect with ./bootstrap.sh verify"
  update_receipt update_failed recovery_failed
  return 4
}
if [[ "$ACTION" == "update" ]]; then
  # Called plainly (not in a `||` list) so errexit stays active inside it.
  run_update "$@"
  exit 0
fi

set -a; # shellcheck disable=SC1090
source "$MANIFEST"; set +a
# A manifest can assign TENANT_ENV too; pin the resolved caller-selected file.
export TENANT_ENV="$MANIFEST"
# The address settings exactly as sourced, before HTTPS or the default fill
# AGENT_ORIGIN in; `paths` reports them for the installer's preflight.
MANIFEST_AGENT_ORIGIN="${AGENT_ORIGIN:-}" MANIFEST_HTTPS_DOMAIN="${HTTPS_DOMAIN:-}"

MODE="${MODE:-}"
[[ "$MODE" == "prod" || "$MODE" == "dev" ]] || die "MODE must be prod or dev (got: $MODE)"
TENANT_NAME="${TENANT_NAME:-${COMPOSE_PROJECT_NAME:-bawthub}}"
[[ "$TENANT_NAME" =~ ^[a-z0-9][a-z0-9_-]{0,47}$ ]] || die "TENANT_NAME must start with a lowercase letter or digit and contain only lowercase letters, digits, '-' or '_' (max 48 chars)"
export TENANT_NAME
GPU="${GPU:-0}"
[[ "$GPU" == "0" || "$GPU" == "1" ]] || die "GPU must be 0 or 1 (got: $GPU)"
[[ -z "${EXTERNAL_REDIS_URL:-}" ]] || die "EXTERNAL_REDIS_URL is not implemented; leave it unset"

# Reject every missing/placeholder setting before generating keys or starting
# any containers. Provider keys are optional; a configured placeholder is not.
required=()
missing() {
  local name="$1" value="${!1:-}"
  [[ -n "$value" && "$value" != *PLACEHOLDER* && "$value" != '<'* ]] || required+=("$name")
}
external_config=0
for key in EXTERNAL_POSTGRES_HOST EXTERNAL_POSTGRES_PORT EXTERNAL_POSTGRES_USER EXTERNAL_POSTGRES_PASSWORD EXTERNAL_POSTGRES_DATABASE EXTERNAL_FRONTEND_DATABASE_URL; do
  [[ -z "${!key:-}" ]] || external_config=1
done
if [[ "$external_config" == "1" ]]; then
  for key in EXTERNAL_POSTGRES_HOST EXTERNAL_POSTGRES_USER EXTERNAL_POSTGRES_PASSWORD EXTERNAL_POSTGRES_DATABASE EXTERNAL_FRONTEND_DATABASE_URL; do missing "$key"; done
elif [[ -n "${LLM_BAWT_POSTGRES_PASSWORD:-}" ]]; then
  # Optional: unset means the stored or (new install) generated password.
  missing LLM_BAWT_POSTGRES_PASSWORD
fi
for key in OPENAI_API_KEY ANTHROPIC_API_KEY LLM_BAWT_XAI_API_KEY \
  LLM_BAWT_POSTGRES_USER LLM_BAWT_POSTGRES_DATABASE FRONTEND_POSTGRES_DATABASE \
  AGENT_ORIGIN FRONTEND_HOST EMBED_IMAGE APP_IMAGE_REF TENANT_FRONTEND_IMAGE_REF \
  BAWTHUB_MASTER_KEY BAWTHUB_MASTER_KEY_FILE LLM_BAWT_SECRET_KEY BRIDGE_CLAUDE_TOKEN_SECRET \
  AGENT_BRIDGE_IMAGE_REF; do
  if [[ -n "${!key:-}" ]]; then missing "$key"; fi
done
[[ -z "${required[*]-}" ]] || die "missing or placeholder manifest values: ${required[*]} ($MANIFEST)"

for port_name in SERVICE_PORT MCP_PORT FRONTEND_PORT EXTERNAL_POSTGRES_PORT; do
  port="${!port_name:-}"
  if [[ -n "$port" ]] && { [[ ! "$port" =~ ^[0-9]{1,5}$ ]] || (( 10#$port < 1 || 10#$port > 65535 )); }; then
    die "$port_name must be a TCP port from 1 to 65535"
  fi
done
# Optional built-in HTTPS (docker-compose.https.yml): a certificate for
# HTTPS_DOMAIN from a DNS-01 challenge, served by a TLS proxy on HTTPS_PORT.
# The address people open becomes https://HTTPS_DOMAIN[:HTTPS_PORT] and the
# plain frontend port stays on this machine. Unset HTTPS_DOMAIN to turn it off.
HTTPS=0
if [[ -n "${HTTPS_DOMAIN:-}" ]]; then
  HTTPS=1
  HTTPS_DOMAIN="$(lowercase "$HTTPS_DOMAIN")"
  https_domain_ok=1
  [[ "$HTTPS_DOMAIN" == *.* && ${#HTTPS_DOMAIN} -le 253 ]] || https_domain_ok=0
  IFS=. read -r -a https_labels <<< "$HTTPS_DOMAIN"
  for label in "${https_labels[@]}"; do
    [[ "$label" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || https_domain_ok=0
  done
  [[ "$https_domain_ok" == 1 && ! "$HTTPS_DOMAIN" =~ ^[0-9.]+$ ]] || \
    die "HTTPS_DOMAIN must be a DNS name you control, such as hub.example.com (got: $HTTPS_DOMAIN)"
  [[ "${HTTPS_DNS_PROVIDER:-}" =~ ^dns_[a-z0-9_]+$ ]] || \
    die "HTTPS_DOMAIN needs HTTPS_DNS_PROVIDER, the acme.sh DNS hook for the domain's DNS host (dns_cf, dns_porkbun, dns_aws, …)"
  HTTPS_PORT="${HTTPS_PORT:-443}"
  [[ "$HTTPS_PORT" =~ ^[0-9]{1,5}$ ]] && (( 10#$HTTPS_PORT >= 1 && 10#$HTTPS_PORT <= 65535 )) || \
    die "HTTPS_PORT must be a TCP port from 1 to 65535"
  HTTPS_PORT=$((10#$HTTPS_PORT))
  (( HTTPS_PORT != 10#${FRONTEND_PORT:-3000} )) || die "HTTPS_PORT and FRONTEND_PORT must differ"
  # Docker Desktop on macOS publishes 443 to this Mac only; the installer's pf
  # forward carries 443 to 8443 for the network (install.sh mac_https_forward).
  HTTPS_PUBLISH_PORT="$HTTPS_PORT"
  # Without that forward (no password given, an unattended update) keep 443.
  [[ "$(uname -s)" != Darwin ]] || (( HTTPS_PORT != 443 )) || \
    [[ ! -f /Library/LaunchDaemons/com.bawthub.https-forward.plist ]] || HTTPS_PUBLISH_PORT=8443
  [[ -z "${HTTPS_ACME_SERVER:-}" || "$HTTPS_ACME_SERVER" =~ ^([a-z_]+|https://[A-Za-z0-9./:_-]+)$ ]] || \
    die "HTTPS_ACME_SERVER must be an acme.sh CA name (letsencrypt, zerossl, …) or an https:// directory URL"
  [[ -z "${HTTPS_ACME_EMAIL:-}" || "$HTTPS_ACME_EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+$ ]] || \
    die "HTTPS_ACME_EMAIL must be an email address"
  https_origin="https://$HTTPS_DOMAIN"
  (( HTTPS_PORT == 443 )) || https_origin+=":$HTTPS_PORT"
  for key in AGENT_ORIGIN LLM_BAWT_PUBLIC_ORIGIN BAWTHUB_AUTH_URL; do
    [[ -z "${!key:-}" || "${!key%/}" == "$https_origin" ]] || \
      die "$key=${!key} conflicts with HTTPS_DOMAIN ($https_origin); remove $key from $MANIFEST or make it $https_origin"
  done
  AGENT_ORIGIN="$https_origin"
  FRONTEND_PUBLISH_PREFIX="127.0.0.1:"
  export HTTPS_DOMAIN HTTPS_DNS_PROVIDER HTTPS_PORT HTTPS_PUBLISH_PORT FRONTEND_PUBLISH_PREFIX
  [[ -z "${HTTPS_ACME_SERVER:-}" ]] || export HTTPS_ACME_SERVER
  [[ -z "${HTTPS_ACME_EMAIL:-}" ]] || export HTTPS_ACME_EMAIL
fi
AGENT_ORIGIN="${AGENT_ORIGIN:-http://${FRONTEND_HOST:-localhost}:${FRONTEND_PORT:-3000}}"
export AGENT_ORIGIN

# URL-encode credentials for the local frontend connection (Compose must not
# interpolate a raw '#' or '@' into a PostgreSQL URL).
url_encode() {
  local value="$1" byte hex i
  local LC_ALL=C
  REPLY=""
  for ((i=0; i<${#value}; i++)); do
    byte="${value:i:1}"
    if [[ "$byte" == [a-zA-Z0-9._~-] ]]; then REPLY+="$byte"
    else printf -v hex '%%%02X' "'$byte"; REPLY+="$hex"
    fi
  done
}

VOICE="${VOICE:-pocket}"
[[ "$VOICE" == "pocket" || "$VOICE" == "live" || "$VOICE" == "external" || "$VOICE" == "off" ]] || \
  die "VOICE must be pocket, live, external or off (got: $VOICE)"
# IMAGE_SOURCE=published (default) accepts only immutable GHCR digests.
# IMAGE_SOURCE=local is the dev loop: app/frontend may also be images built on
# THIS Docker host by deploy/build-local.sh. The localhost/ registry prefix can
# never resolve to Docker Hub, so a missing local image fails instead of
# pulling a look-alike. A local-image tenant is a test tenant, not a release.
IMAGE_SOURCE="${IMAGE_SOURCE:-published}"
[[ "$IMAGE_SOURCE" == "published" || "$IMAGE_SOURCE" == "local" ]] || \
  die "IMAGE_SOURCE must be published or local (got: $IMAGE_SOURCE)"
LOCAL_TAG_RE='[0-9a-f]{7,40}(-dirty-[0-9a-f]{12})?'
# A public repository's workflows publish to ghcr.io/bawthub/public-<name>
# (TASK-2589); a package is never flipped public, so both names stay valid.
local_image_ref() { # $1=ref $2=app|frontend
  [[ "$IMAGE_SOURCE" == "local" && "$1" =~ ^localhost/bawthub/$2:${LOCAL_TAG_RE}$ ]]
}
if ! local_image_ref "${APP_IMAGE_REF:-}" app; then
  [[ "${APP_IMAGE_REF:-}" =~ ^ghcr\.io/bawthub/(public-)?app@sha256:[0-9a-f]{64}$ ]] || \
    die "APP_IMAGE_REF must be a published ghcr.io/bawthub/app@sha256:<64 hex> (or localhost/bawthub/app:<sha> with IMAGE_SOURCE=local)"
fi
# Existing tenant pins remain valid until migrated. New releases use the
# canonical frontend package; both paths still require an immutable digest.
if ! local_image_ref "${TENANT_FRONTEND_IMAGE_REF:-}" frontend; then
  [[ "${TENANT_FRONTEND_IMAGE_REF:-}" =~ ^ghcr\.io/bawthub/(public-frontend|frontend|tenant-frontend)@sha256:[0-9a-f]{64}$ ]] || \
    die "TENANT_FRONTEND_IMAGE_REF must be ghcr.io/bawthub/frontend@sha256:<64 hex> (legacy tenant-frontend digests remain accepted; localhost/bawthub/frontend:<sha> with IMAGE_SOURCE=local)"
fi
# Every tenant runs one agent bridge: the wizard's first bot is an agent.
if ! local_image_ref "${AGENT_BRIDGE_IMAGE_REF:-}" agent-bridge; then
  [[ "${AGENT_BRIDGE_IMAGE_REF:-}" =~ ^ghcr\.io/bawthub/(public-)?agent-bridge@sha256:[0-9a-f]{64}$ ]] || \
    die "AGENT_BRIDGE_IMAGE_REF must be a published ghcr.io/bawthub/agent-bridge@sha256:<64 hex> (or localhost/bawthub/agent-bridge:<sha> with IMAGE_SOURCE=local)"
fi
# Optional CPU embed sidecar (TASK-2448). Our published image must be pinned by
# digest like the others; an operator's own image elsewhere is accepted as given.
if [[ -n "${EMBED_IMAGE:-}" ]] && ! local_image_ref "$EMBED_IMAGE" embed; then
  if [[ "$EMBED_IMAGE" == ghcr.io/bawthub/* ]]; then
    [[ "$EMBED_IMAGE" =~ ^ghcr\.io/bawthub/(public-)?embed@sha256:[0-9a-f]{64}$ ]] || \
      die "EMBED_IMAGE must be a published ghcr.io/bawthub/embed@sha256:<64 hex> (or localhost/bawthub/embed:<sha> with IMAGE_SOURCE=local), or leave it unset"
  fi
fi
# Optional PDF converter for the pdf_convert tool (TASK-2796); off unless set.
if [[ -n "${DOCCONV_IMAGE_REF:-}" ]] && ! local_image_ref "$DOCCONV_IMAGE_REF" docconv; then
  if [[ "$DOCCONV_IMAGE_REF" == ghcr.io/bawthub/* ]]; then
    [[ "$DOCCONV_IMAGE_REF" =~ ^ghcr\.io/bawthub/(public-)?docconv@sha256:[0-9a-f]{64}$ ]] || \
      die "DOCCONV_IMAGE_REF must be a published ghcr.io/bawthub/docconv@sha256:<64 hex> (or localhost/bawthub/docconv:<sha> with IMAGE_SOURCE=local), or leave it unset"
  fi
fi
# The ops runner (TASK-2128) launches one job worker container per approved
# action from this immutable image; it is not a Compose service, so bootstrap
# pulls it explicitly.
TENANT_OPS="${TENANT_OPS:-1}"
[[ "$TENANT_OPS" == "0" || "$TENANT_OPS" == "1" ]] || die "TENANT_OPS must be 0 or 1"
if [[ "$TENANT_OPS" == "1" ]]; then
  [[ "${OPS_WORKER_IMAGE_REF:-}" =~ ^(ghcr\.io/bawthub/(public-)?ops-worker@sha256:[0-9a-f]{64}|sha256:[0-9a-f]{64})$ ]] || \
    die "OPS_WORKER_IMAGE_REF must be a published ghcr.io/bawthub/ops-worker@sha256:<64 hex> (or a local sha256:<64 hex> image ID), or set TENANT_OPS=0"
  export OPS_WORKER_IMAGE_REF
fi
# Agent tools (TASK-2130): CPU Playwright MCP and Crawl4AI, on by default.
# Third-party images, pinned by digest like every other tenant image.
AGENT_TOOLS="${AGENT_TOOLS:-1}"
[[ "$AGENT_TOOLS" == "0" || "$AGENT_TOOLS" == "1" ]] || die "AGENT_TOOLS must be 0 or 1"
if [[ "$AGENT_TOOLS" == "1" ]]; then
  [[ "${PLAYWRIGHT_MCP_IMAGE_REF:-}" =~ ^(docker\.io/)?mcp/playwright(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$ ]] || \
    die "PLAYWRIGHT_MCP_IMAGE_REF must be a digest-pinned mcp/playwright@sha256:<64 hex>, or set AGENT_TOOLS=0"
  [[ "${CRAWL4AI_IMAGE_REF:-}" =~ ^(docker\.io/)?unclecode/crawl4ai(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$ ]] || \
    die "CRAWL4AI_IMAGE_REF must be a digest-pinned unclecode/crawl4ai@sha256:<64 hex>, or set AGENT_TOOLS=0"
fi
if [[ "$IMAGE_SOURCE" == "local" ]]; then
  log "IMAGE_SOURCE=local — TEST TENANT: app=$APP_IMAGE_REF frontend=$TENANT_FRONTEND_IMAGE_REF agent-bridge=$AGENT_BRIDGE_IMAGE_REF"
fi
if [[ "$VOICE" == "pocket" || "$VOICE" == "live" ]]; then
  [[ "${POCKET_IMAGE_REF:-}" =~ ^ghcr\.io/bawthub/(public-)?pocket-tts@sha256:[0-9a-f]{64}$ ]] || \
    die "POCKET_IMAGE_REF must be a published ghcr.io/bawthub/pocket-tts@sha256:<64 hex>"
  [[ "${VOICE_BACKEND_IMAGE_REF:-}" =~ ^ghcr\.io/bawthub/(public-)?voice-backend@sha256:[0-9a-f]{64}$ ]] || \
    die "VOICE_BACKEND_IMAGE_REF must be a published ghcr.io/bawthub/voice-backend@sha256:<64 hex>"
  if [[ -n "${CPU_STT_IMAGE_REF:-}" ]]; then
    [[ "$CPU_STT_IMAGE_REF" =~ ^ghcr\.io/bawthub/(public-)?cpu-stt@sha256:[0-9a-f]{64}$ ]] || \
      die "CPU_STT_IMAGE_REF must be a published ghcr.io/bawthub/cpu-stt@sha256:<64 hex>"
  fi
fi
if [[ "$GPU" == "1" ]]; then
  # GPU=1 adds Moshi TTS/STT on this host's NVIDIA GPU beside Pocket.
  [[ "$VOICE" == "pocket" ]] || die "GPU=1 requires VOICE=pocket (got: $VOICE)"
  [[ "${MOSHI_IMAGE_REF:-}" =~ ^ghcr\.io/bawthub/(public-)?moshi-server@sha256:[0-9a-f]{64}$ ]] || \
    die "MOSHI_IMAGE_REF must be a published ghcr.io/bawthub/moshi-server@sha256:<64 hex> for GPU=1"
  if [[ -n "${WHISPER_IMAGE_REF:-}" ]]; then
    [[ "$WHISPER_IMAGE_REF" =~ ^ghcr\.io/bawthub/(public-)?whisper-stt@sha256:[0-9a-f]{64}$ ]] || \
      die "WHISPER_IMAGE_REF must be a published ghcr.io/bawthub/whisper-stt@sha256:<64 hex>"
  fi
  # The GPU is requested through CDI so a systemd daemon-reload can't take it
  # from the running workers (docker-compose.moshi-gpu.yml explains). Only
  # actions that start the workers need it; down, paths and uninstall must
  # still work on a host whose GPU setup broke.
  case "$ACTION" in
    up|update|dev-reload)
      cdi_dirs="$(docker info --format '{{json .CDISpecDirs}}' 2>/dev/null)" || cdi_dirs=""
      [[ "$cdi_dirs" == *'"/'* ]] || \
        die "GPU=1 needs Docker with CDI enabled (Docker 28.3 or newer turns it on by default)"
      # What Docker itself discovered decides; only a Docker too old to report
      # DiscoveredDevices falls back to the toolkit's own listing.
      if ! cdi_seen="$(docker info --format '{{range .DiscoveredDevices}}{{if eq .Source "cdi"}}{{println .ID}}{{end}}{{end}}' 2>/dev/null)"; then
        cdi_seen="$(nvidia-ctk cdi list 2>/dev/null)" || cdi_seen=""
      fi
      grep -qx 'nvidia.com/gpu=all' <<<"$cdi_seen" || \
        die "GPU=1: Docker sees no NVIDIA CDI device nvidia.com/gpu=all. Run 'sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml' (Toolkit 1.18+ keeps one current with nvidia-cdi-refresh); Docker reads specs from $cdi_dirs"
      ;;
  esac
fi
if [[ -n "${MOSHI_TTS_URL:-}" ]]; then
  # A moshi-server on another machine (e.g. a LAN GPU host) adds Moshi voices
  # beside Pocket; Pocket stays the default provider.
  [[ "$VOICE" == "pocket" ]] || die "MOSHI_TTS_URL requires VOICE=pocket (got: $VOICE)"
  [[ "$GPU" == "0" ]] || die "MOSHI_TTS_URL and GPU=1 both provide Moshi TTS; set only one"
  [[ "$MOSHI_TTS_URL" =~ ^wss?://[A-Za-z0-9._:-]+$ ]] || \
    die "MOSHI_TTS_URL must be a credential-free ws:// or wss:// origin such as ws://192.168.1.20:8089"
fi
if [[ "$VOICE" == "external" ]]; then
  [[ "${EXTERNAL_VOICE_URL:-}" =~ ^https?://[^/@]+$ ]] || \
    die "EXTERNAL_VOICE_URL must be a credential-free HTTP(S) origin for VOICE=external"
fi

# Bridge SSH key dir — exported so the dev overlay can mount it in any action
# (config/up/down). Defaults beside the manifest (gitignored). The keypair is
# only generated + self-authorized on `up` in dev (see provision_bridge_ssh).
BRIDGE_SSH_KEY_DIR="${BRIDGE_SSH_KEY_DIR:-$HERE/.bridge-ssh}"
export BRIDGE_SSH_KEY_DIR
if [[ "$MODE" == "dev" ]]; then
  [[ "${DEV_SOURCE_DIR:-}" == /* && -d "${DEV_SOURCE_DIR:-}/src" && -f "${DEV_SOURCE_DIR:-}/pyproject.toml" && -f "${DEV_SOURCE_DIR:-}/uv.lock" && -f "${DEV_SOURCE_DIR:-}/server.sh" && -f "${DEV_SOURCE_DIR:-}/README.md" && -f "${DEV_SOURCE_DIR:-}/LICENSE" ]] || \
    die "MODE=dev requires an absolute DEV_SOURCE_DIR with src/, pyproject.toml, uv.lock, server.sh, README.md and LICENSE"
  export DEV_SOURCE_DIR
fi
# Optional HMR frontend (TASK-347): a VM-local bawthub frontend/ checkout
# replaces the pinned frontend image. Unset keeps the image.
DEV_FRONTEND=0
if [[ -n "${DEV_FRONTEND_SOURCE_DIR:-}" ]]; then
  [[ "$MODE" == "dev" ]] || die "DEV_FRONTEND_SOURCE_DIR requires MODE=dev"
  [[ "$DEV_FRONTEND_SOURCE_DIR" == /* && -f "$DEV_FRONTEND_SOURCE_DIR/package.json" && -f "$DEV_FRONTEND_SOURCE_DIR/pnpm-lock.yaml" && -f "$DEV_FRONTEND_SOURCE_DIR/hot-reloading.Dockerfile" && -f "$DEV_FRONTEND_SOURCE_DIR/scripts/dev-deps-sync.sh" && -f "$DEV_FRONTEND_SOURCE_DIR/prisma/schema.prisma" ]] || \
    die "DEV_FRONTEND_SOURCE_DIR must be an absolute bawthub frontend/ directory (package.json, pnpm-lock.yaml, hot-reloading.Dockerfile, scripts/dev-deps-sync.sh, prisma/schema.prisma)"
  export DEV_FRONTEND_SOURCE_DIR
  DEV_FRONTEND=1
fi

# The tenant secrets directory. Its path is still named after the retired vault
# master key, so existing tenants keep their secrets where they are: the default
# project beside the manifest, other tenants outside the source tree in a
# per-project directory. Only `import-vault` reads the legacy key itself.
if [[ "$TENANT_NAME" == "bawthub" ]]; then
  BAWTHUB_MASTER_KEY_FILE="${BAWTHUB_MASTER_KEY_FILE:-$HERE/.master-key}"
else
  BAWTHUB_MASTER_KEY_FILE="${BAWTHUB_MASTER_KEY_FILE:-$HOME/.config/bawthub/$TENANT_NAME/.master-key}"
fi
export BAWTHUB_MASTER_KEY_FILE
if [[ -f "$BAWTHUB_MASTER_KEY_FILE" ]]; then
  if [[ -n "${BAWTHUB_MASTER_KEY:-}" && "$BAWTHUB_MASTER_KEY" != "$(< "$BAWTHUB_MASTER_KEY_FILE")" ]]; then
    die "BAWTHUB_MASTER_KEY differs from the existing key at $BAWTHUB_MASTER_KEY_FILE"
  fi
fi
SECRETS_DIR="$(dirname "$BAWTHUB_MASTER_KEY_FILE")"
if [[ "$ACTION" == "paths" ]]; then
  # Scope for the installer's uninstall (TASK-2507): read-only, no Docker.
  printf 'TENANT_NAME=%s\nPROJECT=%s\nSECRETS_DIR=%s\nMANIFEST=%s\nDEPLOY_DIR=%s\n' \
    "$TENANT_NAME" "$TENANT_NAME" "$SECRETS_DIR" "$MANIFEST" "$HERE"
  # What `bh backup` copies (deploy/backup.sh).
  printf 'SECRET_KEY_FILE=%s\nEXTERNAL_DB=%s\nDB_USER=%s\nDB_APP=%s\nDB_FRONTEND=%s\n' \
    "${LLM_BAWT_SECRET_KEY_FILE:-$SECRETS_DIR/.llm-bawt-secret-key}" "$([[ -z "${EXTERNAL_POSTGRES_HOST:-}" ]] && echo 0 || echo 1)" \
    "${LLM_BAWT_POSTGRES_USER:-llm_bawt}" "${LLM_BAWT_POSTGRES_DATABASE:-llm_bawt}" "${FRONTEND_POSTGRES_DATABASE:-bawthub_frontend}"
  # The session override exactly as up will see it (sourced manifest plus
  # inherited environment), before the access mode fills in a default.
  printf 'AUTH_SESSIONS=%s\n' "${BAWTHUB_AUTH_SESSIONS:-}"
  # Sign-in address inputs as sourced, for the installer's passkey preflight.
  printf 'PASSKEY_DOMAIN=%s\nAUTH_URL=%s\nPUBLIC_ORIGIN=%s\nAGENT_ORIGIN=%s\nHTTPS_DOMAIN=%s\nFRONTEND_HOST=%s\n' \
    "${BAWTHUB_AUTH_PASSKEY_DOMAIN:-}" "${BAWTHUB_AUTH_URL:-}" "${LLM_BAWT_PUBLIC_ORIGIN:-}" \
    "$MANIFEST_AGENT_ORIGIN" "$(lowercase "${MANIFEST_HTTPS_DOMAIN:-}")" "${FRONTEND_HOST:-}"
  # The sign-in mode as sourced, and the one recorded by an earlier up (used
  # when ACCESS is unset), in the same precedence as below.
  recorded_access=""
  [[ ! -f "$SECRETS_DIR/.access" || -L "$SECRETS_DIR/.access" ]] || recorded_access="$(< "$SECRETS_DIR/.access")"
  printf 'ACCESS=%s\nRECORDED_ACCESS=%s\n' "${ACCESS:-}" "$recorded_access"
  exit 0
fi
# Is NAME this install's managed name? A rename that never took effect here
# (the start failed, or the installer stopped first) leaves the settings on a
# name the service now lists as an earlier one. That name still belongs to this
# install, so it becomes the current one again and the other its earlier name;
# the certificate and its DNS checks read both from the identity.
lan_identity_serves() {
  local file="$BAWTHUB_LAN_IDENTITY_FILE" name each others="" found="" tmp
  name="$(sed -n '3p' "$file")"
  [[ "$name" != "$1" ]] || return 0
  for each in $(sed -n '4p' "$file"); do
    if [[ "$each" == "$1" ]]; then found=1; else others+=" $each"; fi
  done
  [[ -n "$found" ]] || return 1
  tmp="$(umask 077; mktemp "$file.XXXXXX")" || return 1
  { sed -n '1,2p' "$file"; printf '%s\n%s\n' "$1" "$name$others"; } > "$tmp" && mv -f "$tmp" "$file" || { rm -f "$tmp"; return 1; }
  log "HTTPS: $1 is this installation's address again; $name still leads to it"
}
# DNS provider credentials for HTTPS: KEY=VALUE lines named by the acme.sh
# hook (for example CF_Token, or PORKBUN_API_KEY and PORKBUN_SECRET_API_KEY),
# owner-only. Read by Compose into https-acme alone; never logged.
# Only actions that create https-acme need them: stop, verify and the other
# read-only actions work without the key (Compose then reads an empty file).
if [[ "$HTTPS" == "1" ]]; then
  HTTPS_DNS_ENV_FILE="${HTTPS_DNS_ENV_FILE:-$SECRETS_DIR/https-dns.env}"
  case "$ACTION" in up|update|houses|dev-reload|config) https_creds_needed=1 ;; *) https_creds_needed=0 ;; esac
  if [[ "$HTTPS_DNS_PROVIDER" == dns_bawthub ]]; then
    BAWTHUB_LAN_IDENTITY_FILE="$SECRETS_DIR/.lan-name"
    if (( https_creds_needed )); then
      [[ -f "$BAWTHUB_LAN_IDENTITY_FILE" && ! -L "$BAWTHUB_LAN_IDENTITY_FILE" && -O "$BAWTHUB_LAN_IDENTITY_FILE" ]] && \
        lan_identity_serves "$HTTPS_DOMAIN" || \
        die "Managed HTTPS needs this installation's saved LAN identity. Use the installer to set up a managed name."
      if [[ "$(uname -s)" == Darwin ]]; then lan_mode="$(stat -f '%Lp' "$BAWTHUB_LAN_IDENTITY_FILE")"
      else lan_mode="$(stat -c '%a' "$BAWTHUB_LAN_IDENTITY_FILE")"; fi
      [[ "$lan_mode" == 600 ]] || die "Protect the managed HTTPS identity with chmod 600."
    elif [[ ! -f "$BAWTHUB_LAN_IDENTITY_FILE" || -L "$BAWTHUB_LAN_IDENTITY_FILE" || ! -O "$BAWTHUB_LAN_IDENTITY_FILE" ]]; then
      BAWTHUB_LAN_IDENTITY_FILE=/dev/null
    fi
    export BAWTHUB_LAN_IDENTITY_FILE
    https_creds_needed=0
    HTTPS_DNS_ENV_FILE=/dev/null
  fi
  if (( ! https_creds_needed )) && [[ ! -f "$HTTPS_DNS_ENV_FILE" || -L "$HTTPS_DNS_ENV_FILE" || ! -O "$HTTPS_DNS_ENV_FILE" ]]; then
    HTTPS_DNS_ENV_FILE=/dev/null
  fi
  export HTTPS_DNS_ENV_FILE
fi
if [[ "$HTTPS" == "1" && "$https_creds_needed" == 1 ]]; then
  [[ -f "$HTTPS_DNS_ENV_FILE" && ! -L "$HTTPS_DNS_ENV_FILE" && -O "$HTTPS_DNS_ENV_FILE" ]] || \
    die "HTTPS_DOMAIN needs the DNS provider credentials in $HTTPS_DNS_ENV_FILE (KEY=VALUE lines, chmod 600; the installer's Change settings writes it)"
  if [[ "$(uname -s)" == Darwin ]]; then https_mode="$(stat -f '%Lp' "$HTTPS_DNS_ENV_FILE")"
  else https_mode="$(stat -c '%a' "$HTTPS_DNS_ENV_FILE")"; fi
  [[ "$https_mode" == 600 ]] || die "protect the DNS credentials with chmod 600 '$HTTPS_DNS_ENV_FILE'"
  https_lines=0 n=0
  while IFS= read -r line || [[ -n "$line" ]]; do
    n=$((n + 1)); line="${line%$'\r'}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    [[ "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*=[^[:space:]]+$ ]] || \
      die "$HTTPS_DNS_ENV_FILE line $n must be KEY=VALUE with no spaces (value not shown)"
    https_lines=$((https_lines + 1))
  done < "$HTTPS_DNS_ENV_FILE"
  (( https_lines > 0 )) || die "$HTTPS_DNS_ENV_FILE has no credentials"
  unset line
  export HTTPS_DNS_ENV_FILE
fi
LLM_BAWT_SECRET_KEY_FILE="${LLM_BAWT_SECRET_KEY_FILE:-$SECRETS_DIR/.llm-bawt-secret-key}"
BRIDGE_CLAUDE_TOKEN_SECRET_FILE="${BRIDGE_CLAUDE_TOKEN_SECRET_FILE:-$SECRETS_DIR/.bridge-token-secret}"
export LLM_BAWT_SECRET_KEY_FILE BRIDGE_CLAUDE_TOKEN_SECRET_FILE
load_secret LLM_BAWT_SECRET_KEY "$LLM_BAWT_SECRET_KEY_FILE"
load_secret BRIDGE_CLAUDE_TOKEN_SECRET "$BRIDGE_CLAUDE_TOKEN_SECRET_FILE"
require_secret_format LLM_BAWT_SECRET_KEY "$FERNET_KEY_RE" "$LLM_BAWT_SECRET_KEY_FILE" \
  "a urlsafe-base64 32-byte Fernet key (44 chars ending in '=')"
require_secret_format BRIDGE_CLAUDE_TOKEN_SECRET "$BRIDGE_TOKEN_RE" "$BRIDGE_CLAUDE_TOKEN_SECRET_FILE" \
  "32+ chars of [A-Za-z0-9_-]"

# ── Access posture (TASK-2390) ─────────────────────────────────────────────
# ACCESS=signin: every user signs in (BawtHub sessions), identity headers are
# untrusted and the app API/MCP ports publish on loopback only.
# ACCESS=trusted-lan: the earlier sessionless posture for a trusted network.
# A fresh install defaults to signin. An existing install never changes posture
# silently: with ACCESS unset and no recorded choice, up refuses until the
# operator picks one. The choice is recorded beside the tenant secrets.
ACCESS_FILE="$SECRETS_DIR/.access"
content_hash() { # SHA-256 hex of one file; Linux and macOS ship different tools
  local out
  if command -v sha256sum >/dev/null 2>&1; then
    out="$(sha256sum "$1")" || return 1
  else
    out="$(shasum -a 256 "$1")" || return 1
  fi
  [[ "${out%% *}" =~ ^[0-9a-f]{64}$ ]] || return 1
  printf '%s\n' "${out%% *}"
}
bare_origin_ok() { # http(s)://host[:port], port 1–65535, nothing else
  local port
  [[ "$1" =~ ^https?://([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(:([0-9]{1,5}))?$ ]] || return 1
  port="${BASH_REMATCH[3]}"
  [[ -z "$port" ]] || (( 10#$port >= 1 && 10#$port <= 65535 ))
}
existing_install() { # 0 = existing (or cannot tell), 1 = fresh
  local ids
  [[ ! -e "$LLM_BAWT_SECRET_KEY_FILE" && ! -e "$BRIDGE_CLAUDE_TOKEN_SECRET_FILE" ]] || return 0
  ids="$(docker ps -aq --filter "label=com.docker.compose.project=$TENANT_NAME" 2>/dev/null)" || return 0
  [[ -z "$ids" ]] || return 0
  ids="$(docker volume ls -q --filter "label=com.docker.compose.project=$TENANT_NAME" 2>/dev/null)" || return 0
  [[ -z "$ids" ]] || return 0
  return 1
}
FRESH_INSTALL="" # decided on first use: 1 fresh, 0 existing or unknown
fresh_install() {
  if [[ -z "$FRESH_INSTALL" ]]; then
    if existing_install; then FRESH_INSTALL=0; else FRESH_INSTALL=1; fi
  fi
  [[ "$FRESH_INSTALL" == "1" ]]
}
if [[ -z "${ACCESS:-}" && -f "$ACCESS_FILE" ]]; then
  ACCESS="$(< "$ACCESS_FILE")"
  [[ "$ACCESS" == "signin" || "$ACCESS" == "trusted-lan" ]] || \
    die "$ACCESS_FILE holds an unknown access mode; set ACCESS=signin or ACCESS=trusted-lan in $MANIFEST"
fi
if [[ -z "${ACCESS:-}" ]]; then
  if fresh_install; then
    ACCESS=signin
  elif [[ "$ACTION" == "up" || "$ACTION" == "dev-reload" ]]; then
    die "this tenant already exists (secrets, containers or volumes for project $TENANT_NAME) and no access mode is chosen. Set ACCESS=signin (every user signs in; app API and MCP on loopback only) or ACCESS=trusted-lan (the earlier sessionless behavior, trusted network only) in $MANIFEST and rerun. Nothing was changed."
  else
    # Read-only actions on an undecided existing install keep its behavior.
    ACCESS=trusted-lan
  fi
fi
[[ "$ACCESS" == "signin" || "$ACCESS" == "trusted-lan" ]] || \
  die "ACCESS must be signin or trusted-lan (got: $ACCESS)"
export ACCESS

# Without the proxy's secret the frontend ignores its identity header, so
# starting would sign out everyone the proxy signs in (TASK-3986).
if [[ ( "$ACTION" == "up" || "$ACTION" == "dev-reload" ) && "${BAWTHUB_IDENTITY_HEADERS:-}" == "trusted" ]] \
  && (( $(printf '%s' "${BAWTHUB_IDENTITY_PROXY_SECRET:-}" | wc -c) < 32 )); then
  die "BAWTHUB_IDENTITY_HEADERS=trusted needs BAWTHUB_IDENTITY_PROXY_SECRET (32 or more characters, from 'openssl rand -hex 32') in $MANIFEST. Have your sign-in proxy send the same value as X-BawtHub-Proxy-Secret on every /api/ request, or nobody it signs in gets through. Nothing was changed."
fi

if [[ "$ACCESS" == "signin" ]]; then
  # Only fill in what the manifest left unset; weaker explicit values stay the
  # operator's choice but are called out.
  : "${BAWTHUB_AUTH_SESSIONS:=on}"
  : "${BAWTHUB_IDENTITY_HEADERS:=untrusted}"
  : "${BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY:=anonymous}"
  [[ "$BAWTHUB_AUTH_SESSIONS" == "on" ]] || \
    log "WARNING ACCESS=signin but BAWTHUB_AUTH_SESSIONS=$BAWTHUB_AUTH_SESSIONS: nobody can sign in"
  [[ "$BAWTHUB_IDENTITY_HEADERS" == "untrusted" ]] || \
    log "WARNING BAWTHUB_IDENTITY_HEADERS=$BAWTHUB_IDENTITY_HEADERS: only safe behind an authenticating proxy that strips client identity headers"
  [[ "$BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY" == "anonymous" ]] || \
    log "WARNING BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY=$BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY: visitors without a session can pick a user"
  [[ -n "${BAWTHUB_AUTH_URL:-}" ]] || BAWTHUB_AUTH_URL="${LLM_BAWT_PUBLIC_ORIGIN:-$AGENT_ORIGIN}"
  # The frontend accepts only a bare origin (one optional trailing '/'): no
  # credentials, path, query or fragment; a port must be 1–65535. Check the
  # same here so a bad origin fails before up changes anything.
  BAWTHUB_AUTH_URL="${BAWTHUB_AUTH_URL%/}"
  bare_origin_ok "$BAWTHUB_AUTH_URL" || \
    die "ACCESS=signin needs a bare http(s) sign-in origin such as https://hub.example.com[:port]; set LLM_BAWT_PUBLIC_ORIGIN or BAWTHUB_AUTH_URL (got: ${BAWTHUB_AUTH_URL:-nothing})"
  # The frontend refuses a passkey domain that is not the sign-in host or a
  # parent of it; fail here, before up recreates anything.
  if [[ -n "${BAWTHUB_AUTH_PASSKEY_DOMAIN:-}" && "$BAWTHUB_AUTH_SESSIONS" != off ]]; then
    auth_host="$(sed -E 's#^https?://(\[[^]]*\]|[^:/]*).*$#\1#' <<<"$BAWTHUB_AUTH_URL")"
    auth_host="$(lowercase "$auth_host")"; passkey_domain="$(lowercase "$BAWTHUB_AUTH_PASSKEY_DOMAIN")"; passkey_domain="${passkey_domain%.}"
    [[ "$auth_host" == "$passkey_domain" || "$auth_host" == *".$passkey_domain" ]] || \
      die "BAWTHUB_AUTH_PASSKEY_DOMAIN=$BAWTHUB_AUTH_PASSKEY_DOMAIN must be the sign-in host $auth_host or a parent of it; change one of them in $MANIFEST"
  fi
  [[ ! "$BAWTHUB_AUTH_URL" =~ ^https?://(localhost|127\.0\.0\.1)(:|$) ]] || \
    log "WARNING sign-in origin is $BAWTHUB_AUTH_URL: sign-in works only from this machine; set FRONTEND_HOST, AGENT_ORIGIN or LLM_BAWT_PUBLIC_ORIGIN to the address people open"
  # One address people open (TASK-2523): agents are told LLM_BAWT_PUBLIC_ORIGIN
  # and inspection renders BAWTHUB_AUTH_URL, so a sign-in-only setting fills both.
  [[ -n "${LLM_BAWT_PUBLIC_ORIGIN:-}" ]] || LLM_BAWT_PUBLIC_ORIGIN="$BAWTHUB_AUTH_URL"
  export BAWTHUB_AUTH_SESSIONS BAWTHUB_IDENTITY_HEADERS BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY BAWTHUB_AUTH_URL LLM_BAWT_PUBLIC_ORIGIN
  # Owner setup code held by the installer (TASK-2507): created once on `up`,
  # 0600, and passed to the frontend, which pins the pending setup to it. It
  # survives restarts, never appears in a log, and is useless once the owner
  # exists. Delete the file and run `up` again to replace it.
  OWNER_SETUP_CODE_FILE="$SECRETS_DIR/.owner-setup-code"
  if [[ ! -f "$OWNER_SETUP_CODE_FILE" && "$ACTION" == "up" ]]; then
    code="$( { LC_ALL=C tr -dc 'ABCDEFGHJKMNPQRSTVWXYZ23456789' < /dev/urandom 2>/dev/null | head -c 20; } || true)"
    [[ ${#code} == 20 ]] || die "could not generate the owner setup code"
    store_secret "${code:0:4}-${code:4:4}-${code:8:4}-${code:12:4}-${code:16:4}" "$OWNER_SETUP_CODE_FILE"
    unset code
  fi
  BAWTHUB_OWNER_SETUP_CODE=""
  [[ ! -f "$OWNER_SETUP_CODE_FILE" ]] || BAWTHUB_OWNER_SETUP_CODE="$(< "$OWNER_SETUP_CODE_FILE")"
  export BAWTHUB_OWNER_SETUP_CODE
fi
# House previews: signin tenants put each house's preview port behind the
# sign-in gate (a signed-in user gets a one-use link from the frontend);
# trusted-lan keeps the earlier open preview. Opt-out: BAWT_HOUSE_PREVIEW_GATE=off.
if [[ "$ACCESS" == "signin" ]]; then
  : "${BAWT_HOUSE_PREVIEW_GATE:=on}"
  [[ "$BAWT_HOUSE_PREVIEW_GATE" == "on" ]] || \
    log "WARNING ACCESS=signin but BAWT_HOUSE_PREVIEW_GATE=$BAWT_HOUSE_PREVIEW_GATE: house previews are open to anyone who can reach their ports, with nobody signed in"
else
  : "${BAWT_HOUSE_PREVIEW_GATE:=off}"
fi
[[ "$BAWT_HOUSE_PREVIEW_GATE" == "on" || "$BAWT_HOUSE_PREVIEW_GATE" == "off" ]] || \
  die "BAWT_HOUSE_PREVIEW_GATE must be on or off (got: $BAWT_HOUSE_PREVIEW_GATE)"
export BAWT_HOUSE_PREVIEW_GATE
# llm-bawt enforcement: signin tenants require a credential on the app API
# (8642) and MCP (8001) and refuse unlisted Host headers. The two auth modes
# are only defaults while no settings row exists, so verify reads the
# effective modes from the app. Opt-out: set that one variable in the manifest.
# trusted-lan leaves all three at the app's own defaults.
ENFORCE_VARS=(LLM_BAWT_API_AUTH_MODE LLM_BAWT_MCP_AUTH_MODE LLM_BAWT_HOST_GUARD)
# The app reads an unknown auth mode as off, so a typo must stop here.
for var in "${ENFORCE_VARS[@]}"; do
  value="${!var:-}"
  if [[ "$var" == "LLM_BAWT_HOST_GUARD" ]]; then
    [[ -z "$value" || "$value" == "enforce" || "$value" == "report" || "$value" == "off" ]] || \
      die "LLM_BAWT_HOST_GUARD must be enforce, report or off (got: $value)"
  else
    [[ -z "$value" || "$value" == "enforce" || "$value" == "log" || "$value" == "off" ]] || \
      die "$var must be enforce, log or off (got: $value)"
  fi
done
if [[ "$ACCESS" == "signin" ]]; then
  for var in "${ENFORCE_VARS[@]}"; do
    [[ -n "${!var:-}" ]] || printf -v "$var" enforce
    [[ "${!var}" == "enforce" ]] || \
      log "WARNING ACCESS=signin but $var=${!var}: not enforced, so the app accepts requests it would otherwise refuse"
    export "${var?}"
  done
  # The sign-in host may reach the app by that name; loopback and the Compose
  # service name are always allowed.
  if [[ -z "${LLM_BAWT_ALLOWED_HOSTS:-}" ]]; then
    LLM_BAWT_ALLOWED_HOSTS="$(sed -E 's#^https?://(\[[^]]*\]|[^:/]*).*$#\1#; s#^\[(.*)\]$#\1#' <<<"$BAWTHUB_AUTH_URL")"
    export LLM_BAWT_ALLOWED_HOSTS
  fi
  [[ "${BAWTHUB_ORIGIN_CHECK:-enforce}" != "off" && "${BAWTHUB_ORIGIN_CHECK:-enforce}" != "report" ]] || \
    log "WARNING ACCESS=signin but BAWTHUB_ORIGIN_CHECK=$BAWTHUB_ORIGIN_CHECK: other websites can send writes to BawtHub as a signed-in user"
fi
# The app API (8642) and MCP (8001) publish on loopback unless the operator
# opts out; the frontend, houses and voice reach the app on the Compose network.
PUBLISH_APP_PORTS="${PUBLISH_APP_PORTS:-0}"
[[ "$PUBLISH_APP_PORTS" == "0" || "$PUBLISH_APP_PORTS" == "1" ]] || die "PUBLISH_APP_PORTS must be 0 or 1"
if [[ "$ACCESS" == "trusted-lan" || "$PUBLISH_APP_PORTS" == "1" ]]; then
  APP_PUBLISH_PREFIX=""
else
  APP_PUBLISH_PREFIX="127.0.0.1:"
fi
export APP_PUBLISH_PREFIX
log "access: $ACCESS (app API and MCP ports: ${APP_PUBLISH_PREFIX:-all interfaces})"

# Any EXTERNAL_POSTGRES_* setting selects external mode; incomplete settings
# were rejected above, so we never silently boot against the local DB instead.
EXTERNAL_DB=0
if [[ "$external_config" == "1" ]]; then
  EXTERNAL_DB=1
  [[ -n "${EXTERNAL_FRONTEND_DATABASE_URL:-}" ]] || \
    die "EXTERNAL_POSTGRES_HOST is set but EXTERNAL_FRONTEND_DATABASE_URL is not — the frontend needs its own DB URL"
else
  # The local DB password lives 0600 beside the other tenant secrets. A
  # manifest value still works and must match a stored one. Only a brand-new
  # install gets a generated password (stored by up before PostgreSQL first
  # starts); an existing database's password is never invented.
  LLM_BAWT_POSTGRES_PASSWORD_FILE="$SECRETS_DIR/.postgres-password"
  load_secret LLM_BAWT_POSTGRES_PASSWORD "$LLM_BAWT_POSTGRES_PASSWORD_FILE"
  if [[ -f "$LLM_BAWT_POSTGRES_PASSWORD_FILE" && -z "${LLM_BAWT_POSTGRES_PASSWORD:-}" ]]; then
    die "$LLM_BAWT_POSTGRES_PASSWORD_FILE is empty; restore it from backup (or set LLM_BAWT_POSTGRES_PASSWORD in $MANIFEST and remove the empty file)"
  fi
  if [[ -z "${LLM_BAWT_POSTGRES_PASSWORD:-}" ]]; then
    if [[ "$ACTION" == "config" ]] && fresh_install; then
      # Validating a new install before its first up: render with a marker,
      # never stored; up generates and stores the real password.
      LLM_BAWT_POSTGRES_PASSWORD="generated-by-first-up"
    elif [[ "$ACTION" != "up" ]]; then
      die "no local DB password yet; run ./bootstrap.sh up first (it generates one for a new install)"
    elif fresh_install; then
      LLM_BAWT_POSTGRES_PASSWORD="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
      POSTGRES_PASSWORD_GENERATED=1
    else
      die "this tenant already has data but its local DB password is neither in $MANIFEST nor in $LLM_BAWT_POSTGRES_PASSWORD_FILE. Put the existing password in LLM_BAWT_POSTGRES_PASSWORD (or that file, mode 0600) and rerun; bootstrap never replaces an existing database password."
    fi
  fi
  export LLM_BAWT_POSTGRES_PASSWORD
  [[ "${FRONTEND_POSTGRES_DATABASE:-bawthub_frontend}" != "${LLM_BAWT_POSTGRES_DATABASE:-llm_bawt}" ]] || \
    die "FRONTEND_POSTGRES_DATABASE must differ from LLM_BAWT_POSTGRES_DATABASE"
  [[ "${LLM_BAWT_POSTGRES_HOST:-postgres}" == "postgres" && "${LLM_BAWT_POSTGRES_PORT:-5432}" == "5432" ]] || \
    die "local DB mode requires the app to use postgres:5432 (use EXTERNAL_POSTGRES_* for external DBs)"
fi
if [[ "$EXTERNAL_DB" == "1" ]]; then
  FRONTEND_DATABASE_URL="$EXTERNAL_FRONTEND_DATABASE_URL"
else
  url_encode "${LLM_BAWT_POSTGRES_USER:-llm_bawt}"; db_user_url="$REPLY"
  url_encode "$LLM_BAWT_POSTGRES_PASSWORD"; db_password_url="$REPLY"
  url_encode "${FRONTEND_POSTGRES_DATABASE:-bawthub_frontend}"; db_name_url="$REPLY"
  FRONTEND_DATABASE_URL="postgresql://${db_user_url}:${db_password_url}@postgres:5432/${db_name_url}?schema=public"
fi
export FRONTEND_DATABASE_URL
# Pocket's catalog uses the SAME per-tenant Prisma DB as the frontend.
VOICE_DATABASE_URL="$FRONTEND_DATABASE_URL"
export VOICE_DATABASE_URL
# TASK-2842: no container's environment carries a password, key or database
# URL. Each value is a raw file in a root-only directory that services bind
# read-only at /run/secrets/NAME (their env holds only NAME_FILE). The files
# are 0444 for non-root container users; the 0700 directory keeps them from
# anyone else on the host. Every file always exists (empty until known), so a
# bind never makes the daemon create a directory in its place.
if [[ "$EXTERNAL_DB" == "1" ]]; then
  TENANT_APP_DB_PASSWORD="$EXTERNAL_POSTGRES_PASSWORD"
else
  TENANT_APP_DB_PASSWORD="$LLM_BAWT_POSTGRES_PASSWORD"
fi
TENANT_SECRET_FILES_DIR="$SECRETS_DIR/files"
export TENANT_SECRET_FILES_DIR

# TASK-2902: the bots' own copy of the system's source. Public clones of
# BawtHub and llm-bawt live in the tenant's state directory and are bound
# read-write into every bridge at /home/bridge/dev/{bawthub,llm-bawt}, so a bot
# can read how the system works. Each run moves them to the running version; a
# checkout with local edits or commits is left alone. A full uninstall
# removes them with the rest of the state directory.
SOURCE_CHECKOUTS_DIR="${BAWTHUB_SOURCE_CHECKOUTS_DIR:-${TENANT_STATE_DIR:-$HOME/.local/share/bawthub/$TENANT_NAME}/source}"
export SOURCE_CHECKOUTS_DIR

# TASK-4939: public addresses the bots' workspace refuses, besides the one the
# internet sees (which it looks up itself): those on this computer's own network
# cards, plus any the manifest lists.
BAWT_WORKSPACE_REFUSED="$({ ip -4 -o addr show 2>/dev/null || ifconfig 2>/dev/null || true; } | python3 -I -c '
import ipaddress, re, sys
listed = {ipaddress.IPv4Address(part) for part in sys.argv[1].replace(",", " ").split()}
own = {ipaddress.IPv4Address(found) for found in re.findall(r"\binet (?:addr:)?([0-9.]+)", sys.stdin.read())}
print(" ".join(map(str, sorted(listed | {address for address in own if address.is_global}))))
' "${BAWT_WORKSPACE_REFUSED:-}" 2>/dev/null)" || die "BAWT_WORKSPACE_REFUSED must be IPv4 addresses, separated by spaces or commas"
export BAWT_WORKSPACE_REFUSED
SOURCE_REPO_BAWTHUB="${BAWTHUB_SOURCE_REPO:-https://github.com/bawthub/bawthub.git}"
SOURCE_REPO_LLM_BAWT="${LLM_BAWT_SOURCE_REPO:-https://github.com/bawthub/llm-bawt.git}"
SOURCE_SHA_RE='^[0-9a-f]{40}$'

# $1=folder name $2=public URL $3=commit this install runs (may be empty).
# Never fails the install: a problem is reported and the checkout is left as
# it is (the next run retries).
source_checkout() {
  local name="$1" url="$2" want="$3" dir="$SOURCE_CHECKOUTS_DIR/$1" target="" head
  # safe.directory: a root-run install works in folders it handed to the
  # bridge user, which Git otherwise refuses as another user's repository.
  local -a g=(env GIT_TERMINAL_PROMPT=0 git -C "$dir" -c advice.detachedHead=false -c safe.directory="$dir")
  if [[ ! -d "$dir/.git" ]]; then
    if [[ -n "$(ls -A "$dir" 2>/dev/null)" ]]; then
      log "bot source: $dir has files but is not a Git checkout; left as it is"; return 0
    fi
    # Clone into the existing folder: a running bridge may have it mounted.
    log "bot source: downloading ${name}…"
    if ! env GIT_TERMINAL_PROMPT=0 git clone -q --filter=blob:none "$url" "$dir" >&2; then
      log "bot source: could not download $url; the bots start without the $name source"; return 0
    fi
  elif [[ -n "$("${g[@]}" status --porcelain --untracked-files=no 2>/dev/null)" ]]; then
    log "bot source: $dir has local edits; left at its current version"; return 0
  fi
  if [[ "$want" =~ $SOURCE_SHA_RE ]] && "${g[@]}" fetch -q origin "$want" >/dev/null 2>&1; then
    target="$want"
  elif "${g[@]}" fetch -q origin HEAD >/dev/null 2>&1; then
    target="$("${g[@]}" rev-parse FETCH_HEAD)"
    if [[ -n "$want" ]]; then
      log "bot source: $name ${want:0:12} is not in the public repository; using its latest public version"
    else
      log "bot source: the running $name version is unknown; using its latest public version"
    fi
  else
    log "bot source: could not update $name; left at its current version"; return 0
  fi
  head="$("${g[@]}" rev-parse -q --verify HEAD 2>/dev/null || true)"
  [[ "$head" != "$target" ]] || { log "bot source: $name at ${target:0:12}"; return 0; }
  if [[ -n "$head" ]] && ! "${g[@]}" merge-base --is-ancestor "$head" "$target" >/dev/null 2>&1 \
    && [[ -z "$("${g[@]}" branch -r --contains "$head" 2>/dev/null)" ]]; then
    log "bot source: $dir has local commits; left at its current version"; return 0
  fi
  if ! "${g[@]}" checkout -q --detach "$target" >/dev/null 2>&1; then
    log "bot source: could not move $dir to ${target:0:12} (files in the way?); left as it is"; return 0
  fi
  log "bot source: $name at ${target:0:12}"
}

# Both folders must exist before any bridge starts (their binds never create
# host paths). BawtHub follows this installation's release; llm-bawt follows
# the commit the agent bridge image was built from.
sync_source_checkouts() {
  local root="$HERE/.." bawthub_want="" llm_bawt_want=""
  mkdir -p "$SOURCE_CHECKOUTS_DIR/bawthub" "$SOURCE_CHECKOUTS_DIR/llm-bawt" || \
    die "could not create $SOURCE_CHECKOUTS_DIR"
  if ! git --version >/dev/null 2>&1; then
    log "bot source: Git is not installed; the bots start without the BawtHub source"; return 0
  fi
  if [[ -f "$root/.bawthub-release" ]]; then
    bawthub_want="$(sed -n 's/^SOURCE_COMMIT=//p' "$root/.bawthub-release" | head -n 1)"
  elif [[ -d "$root/.git" ]]; then
    bawthub_want="$(git -C "$root" rev-parse -q --verify HEAD 2>/dev/null || true)"
  fi
  llm_bawt_want="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' \
    "$AGENT_BRIDGE_IMAGE_REF" 2>/dev/null || true)"
  [[ "$llm_bawt_want" =~ $SOURCE_SHA_RE ]] || llm_bawt_want=""
  source_checkout bawthub "$SOURCE_REPO_BAWTHUB" "$bawthub_want"
  source_checkout llm-bawt "$SOURCE_REPO_LLM_BAWT" "$llm_bawt_want"
  # The bridge user (uid 1000) works in them; a root-run install would leave
  # them root's.
  if [[ "$(id -u)" == 0 ]]; then chown -R 1000:1000 "$SOURCE_CHECKOUTS_DIR" 2>/dev/null || true; fi
}
# House previews never get the installation's own credentials (TASK-4024). The
# limited login is set up by set_up_preview_login; the token only makes links
# through the preview gates, and stays with the main site. Both live in the secret files themselves. The database URL is
# written only once the login is proved limited, so a house never holds one
# that can do more.
preview_secret() { # $1=file name; REPLY = its value, made on first use
  REPLY="$(cat "$TENANT_SECRET_FILES_DIR/$1" 2>/dev/null || true)"
  [[ "$REPLY" =~ ^[0-9a-f]{64}$ ]] || REPLY="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
}
# REPLY = the frontend database's URL with the preview login named after the
# database (a server's logins are shared by all its databases). Empty when the
# URL carries its password as an option, which a copy would hand on.
preview_database_url() { # $1=password
  local re='^(postgres(ql)?://)([^/@]*@)?([^/?]+/)([^?]+)([?].*)?$' role options=""
  REPLY=""
  [[ "$FRONTEND_DATABASE_URL" =~ $re ]] || return 0
  options="${BASH_REMATCH[6]:-}"
  # Tested without =~, which would replace the parts matched above.
  case "$options" in *user=*|*password=*) return 0 ;; esac
  role="${BASH_REMATCH[5]}_preview"
  # Postgres cuts names at 63 bytes.
  (( ${#role} <= 63 )) || role="preview_$(printf '%s' "$role" | cksum | cut -d' ' -f1)"
  REPLY="${BASH_REMATCH[1]}${role}:$1@${BASH_REMATCH[4]}${BASH_REMATCH[5]}${options}"
}
write_secret_files() {
  local name value
  ( umask 077; mkdir -p "$TENANT_SECRET_FILES_DIR" ) && chmod 700 "$TENANT_SECRET_FILES_DIR" || \
    die "could not create $TENANT_SECRET_FILES_DIR"
  # A house's gate only checks a link request, so it gets the fingerprint of
  # its own token (housePreviewGate.ts derives the token from PREVIEW_TOKEN):
  # what a bot can read there opens no preview, its own included.
  local i gates=()
  for ((i = 1; i <= HOUSES; i++)); do gates+=("PREVIEW_GATE_h$i"); done
  for name in LLM_BAWT_SECRET_KEY BRIDGE_CLAUDE_TOKEN_SECRET APP_DB_PASSWORD DATABASE_URL \
      PREVIEW_TOKEN PREVIEW_DATABASE_PASSWORD PREVIEW_DATABASE_URL ${gates[@]+"${gates[@]}"}; do
    case "$name" in
      LLM_BAWT_SECRET_KEY) value="${LLM_BAWT_SECRET_KEY:-}" ;;
      BRIDGE_CLAUDE_TOKEN_SECRET) value="${BRIDGE_CLAUDE_TOKEN_SECRET:-}" ;;
      APP_DB_PASSWORD) value="$TENANT_APP_DB_PASSWORD" ;;
      DATABASE_URL) value="$FRONTEND_DATABASE_URL" ;;
      PREVIEW_TOKEN) preview_secret "$name"; value="$REPLY" ;;
      PREVIEW_DATABASE_PASSWORD) preview_secret "$name"; value="$REPLY" ;;
      # Houses mount it, so it must exist; set_up_preview_login fills it.
      PREVIEW_DATABASE_URL) [[ ! -f "$TENANT_SECRET_FILES_DIR/$name" ]] || continue; value="" ;;
      PREVIEW_GATE_*)
        value="$(printf '%s:%s' "$(cat "$TENANT_SECRET_FILES_DIR/PREVIEW_TOKEN")" "${name#PREVIEW_GATE_}" | content_hash -)" && \
          value="$(printf '%s' "$value" | content_hash -)" || die "could not derive $name" ;;
    esac
    # Keep an unchanged file's inode: running containers bind-mount it, and
    # Docker Desktop leaves a replaced file unreadable inside them until they
    # are recreated, which a same-version re-run doesn't do.
    if [[ -f "$TENANT_SECRET_FILES_DIR/$name" ]] && \
       [[ "$(cat "$TENANT_SECRET_FILES_DIR/$name" 2>/dev/null)" == "$value" ]]; then
      continue
    fi
    ( umask 077; printf '%s' "$value" > "$TENANT_SECRET_FILES_DIR/.$name.tmp" ) && \
      chmod 444 "$TENANT_SECRET_FILES_DIR/.$name.tmp" && \
      mv -f "$TENANT_SECRET_FILES_DIR/.$name.tmp" "$TENANT_SECRET_FILES_DIR/$name" || \
      die "could not write the $name secret file"
  done
}

# App-DB connection settings for the database preflight,
# passed into the frontend container by name, never on a command line.
app_db_env() {
  if [[ "$EXTERNAL_DB" == "1" ]]; then
    DB_APP_HOST="$EXTERNAL_POSTGRES_HOST"
    DB_APP_PORT="${EXTERNAL_POSTGRES_PORT:-5432}"
    DB_APP_USER="$EXTERNAL_POSTGRES_USER"
    DB_APP_PASSWORD="$EXTERNAL_POSTGRES_PASSWORD"
    DB_APP_DATABASE="$EXTERNAL_POSTGRES_DATABASE"
    DB_INIT_CREATE=0
  else
    DB_APP_HOST=postgres
    DB_APP_PORT=5432
    DB_APP_USER="${LLM_BAWT_POSTGRES_USER:-llm_bawt}"
    DB_APP_PASSWORD="$LLM_BAWT_POSTGRES_PASSWORD"
    DB_APP_DATABASE="${LLM_BAWT_POSTGRES_DATABASE:-llm_bawt}"
    DB_INIT_CREATE=1
  fi
  export DB_APP_HOST DB_APP_PORT DB_APP_USER DB_APP_PASSWORD DB_APP_DATABASE DB_INIT_CREATE
}

# Written in place: running houses bind-mount this file, and a replaced one
# would leave them the old login until they are recreated.
put_preview_database_url() { # $1=file $2=URL, or nothing to withhold it
  [[ "$(cat "$1")" != "$2" ]] || return 0
  chmod 600 "$1" && printf '%s' "$2" > "$1" && chmod 444 "$1" || die "could not write $1"
}

# The refused login still has connections nobody here may end from the database.
# They live in the houses, so restarting those ends them; the emptied URL file
# keeps the previews from connecting again.
disconnect_previews() {
  local service services running=()
  services="$(compose ps --status running --services)" || \
    die "could not list the houses to disconnect their previews from the database; run this again"
  while IFS= read -r service; do
    [[ ! "$service" =~ ^house-h[1-9][0-9]*$ ]] || running+=("$service")
  done <<< "$services"
  (( ${#running[@]} > 0 )) || return 0
  log "restarting the houses: their previews are still connected with the refused login"
  compose restart "${running[@]}" >&2 || die "could not disconnect the house previews from the database; run this again"
  # The house step later refuses a house that is still starting.
  compose up -d --no-deps --no-build --no-recreate --wait --wait-timeout 180 "${running[@]}" >&2 || \
    log "WARNING the restarted houses are not healthy yet"
}

# Give house previews their limited database login, after the migrations so it
# covers every table. Only previews depend on it, so a problem never stops the
# start; without the login they load no data.
set_up_preview_login() {
  local url rc=0 file="$TENANT_SECRET_FILES_DIR/PREVIEW_DATABASE_URL"
  house_preview_mode
  (( HOUSES > 0 )) && [[ "$REPLY" == on ]] || return 0
  write_secret_files
  preview_secret PREVIEW_DATABASE_PASSWORD
  preview_database_url "$REPLY"; url="$REPLY"
  if [[ -z "$url" ]]; then
    put_preview_database_url "$file" ""
    log "WARNING house previews get no database: write EXTERNAL_FRONTEND_DATABASE_URL as postgresql://user:password@host/database, without user or password options after the ?"
    return 0
  fi
  DATABASE_URL="$FRONTEND_DATABASE_URL" PREVIEW_DATABASE_URL="$url" \
    compose run --rm --no-deps -T -e DATABASE_URL -e PREVIEW_DATABASE_URL --entrypoint node \
    frontend scripts/tenant-db-preview-role.mjs >&2 || rc=$?
  if (( rc == 0 )); then put_preview_database_url "$file" "$url"; else put_preview_database_url "$file" ""; fi
  (( rc != 4 )) || disconnect_previews
  url="${url#*://}"
  case "$rc" in
    0) ;;
    3) log "WARNING house previews load no data yet. Have a database administrator create the login \"${url%%:*}\" (CREATE ROLE … LOGIN), or set its password again, with the password in $TENANT_SECRET_FILES_DIR/PREVIEW_DATABASE_PASSWORD, then run this again and restart the houses. HOUSE_PREVIEW=off turns previews off instead." ;;
    *) log "WARNING house previews load no data: their limited database login could not be set up (reason above). The rest of BawtHub is not affected. Once that is fixed, run this again and restart the houses." ;;
  esac
}

# A copy of both databases from before another release starts on them: that
# release migrates them, and only a copy brings the earlier state back. Not
# when going back to the previous release, and not on a first install. Copies
# wait in .update/databases/TENANT; the newest two are kept once a start
# succeeds. Until then a failed try replaces the copy of the failed try before
# it, so the ones from before the trouble stay and the disk doesn't fill up.
# `first-copy` names the copy from before this release first touched the
# databases: later tries copy what that one may have changed. It is written
# before anything can change them, and goes once a start succeeds. An external
# database has its own backups.
DB_BACKUP=""
DB_BACKUP_PG=(compose exec -T postgres)
DB_BACKUP_USER="${LLM_BAWT_POSTGRES_USER:-llm_bawt}"
DB_BACKUP_APP="${LLM_BAWT_POSTGRES_DATABASE:-llm_bawt}"
DB_BACKUP_FRONTEND="${FRONTEND_POSTGRES_DATABASE:-bawthub_frontend}"
# REPLY = the folder for the copies when this start needs one, else empty.
# Stops when the disk has less room than the databases take.
database_backup_plan() {
  local names service ref running changed=0 need=0 images=0 size free dir device where=""
  REPLY=""
  [[ "$MODE" != dev && "$EXTERNAL_DB" != 1 && "${BAWTHUB_GOING_BACK:-0}" != 1 ]] || return 0
  for service in app frontend; do
    ref="$APP_IMAGE_REF"; [[ "$service" == app ]] || ref="$TENANT_FRONTEND_IMAGE_REF"
    running="$(docker ps -a --filter "label=com.docker.compose.project=$TENANT_NAME" \
      --filter "label=com.docker.compose.service=$service" --format '{{.Image}}' 2>/dev/null | head -n 1)" || running=""
    # The same image can carry a registry's name or a release bundle's.
    [[ "${running##*@}" == "${ref##*@}" ]] || changed=1
  done
  (( changed )) || return 0
  names="$("${DB_BACKUP_PG[@]}" psql -U "$DB_BACKUP_USER" -d "$DB_BACKUP_APP" -Atc 'SELECT datname FROM pg_database' </dev/null)" || \
    die "could not list the databases to back them up; your data was not changed"
  grep -qxF "$DB_BACKUP_FRONTEND" <<< "$names" || return 0  # first install
  dir="$(dirname "$MANIFEST")/.update/databases/$TENANT_NAME"
  ( umask 077; mkdir -p "$dir" ) || die "could not create $dir; your data was not changed"
  for ref in "$DB_BACKUP_APP" "$DB_BACKUP_FRONTEND"; do
    size="$("${DB_BACKUP_PG[@]}" psql -U "$DB_BACKUP_USER" -d "$ref" -Atc 'SELECT pg_database_size(current_database()) / 1024' </dev/null || true)"
    [[ "$size" =~ ^[0-9]+$ ]] || die "could not read the size of the $ref database to back it up; your data was not changed"
    need=$((need + size))
  done
  read -r device free < <(df -Pk "$dir" | awk 'END { print $1, $4 }') || true
  [[ "$free" =~ ^[0-9]+$ ]] || die "could not read the free space in $dir; your data was not changed"
  # The images this update still has to download land on the same disk.
  if [[ "${BAWTHUB_UPDATE_IMAGE_KIB:-}" =~ ^[0-9]+$ && -d "${BAWTHUB_UPDATE_IMAGE_ROOT:-}" ]] && \
      [[ "$(df -Pk "$BAWTHUB_UPDATE_IMAGE_ROOT" | awk 'END { print $1 }')" == "$device" ]]; then
    images="$BAWTHUB_UPDATE_IMAGE_KIB"; where=", $(gib $((images * 1024))) of it for the update's downloads"
  fi
  (( free >= need + images )) || \
    die "not enough room to save a copy of your data before updating: it needs $(gib $(((need + images) * 1024))) free in $dir$where, and there is $(gib $((free * 1024))). Free up space there and try again. Your data was not changed"
  REPLY="$dir"
}
database_copies() { find "$1" -mindepth 1 -maxdepth 1 -type d ! -name '*.part' | sort; }
backup_databases() { # $1 = database_backup_plan's folder
  local dir="$1" copies first
  [[ -n "$dir" ]] || return 0
  first="$dir/first-copy"
  step "Saving a copy of your data"
  dir+="/$(date -u +%Y%m%dT%H%M%SZ)"
  heartbeat_start "Saving a copy of the databases"
  if ! ( umask 077; mkdir "$dir.part" && \
      "${DB_BACKUP_PG[@]}" pg_dump -U "$DB_BACKUP_USER" -Fc -x "$DB_BACKUP_APP" </dev/null > "$dir.part/app.dump" && \
      "${DB_BACKUP_PG[@]}" pg_dump -U "$DB_BACKUP_USER" -Fc -x "$DB_BACKUP_FRONTEND" </dev/null > "$dir.part/frontend.dump" && \
      mv "$dir.part" "$dir" && \
      { [[ -f "$first" && -d "$(cat "$first")" ]] || { printf '%s\n' "$dir" > "$first.part" && mv -f "$first.part" "$first"; }; } ); then
    rm -rf -- "$dir.part" "$first.part"
    die "could not save a copy of the databases before the update; nothing was changed in them"
  fi
  heartbeat_stop
  DB_BACKUP="$dir"
  log "databases: saved a copy in $DB_BACKUP"
  # Two from before, one from the first failed try, and this one.
  copies="$(database_copies "$(dirname "$dir")")"
  if (( $(wc -l <<< "$copies") > 4 )); then
    rm -rf -- "$(grep -vxF -e "$dir" -e "$(cat "$first")" <<< "$copies" | tail -n 1)"
  fi
}
prune_database_backups() { # after a start that made one: keep the newest two
  local old dir
  [[ -n "$DB_BACKUP" ]] || return 0
  dir="$(dirname "$DB_BACKUP")"
  # An update cut off while saving leaves a .part, which is not a copy.
  { find "$dir" -mindepth 1 -maxdepth 1 -type d -name '*.part'
    database_copies "$dir" | sort -r | tail -n +3
  } | while IFS= read -r old; do
    rm -rf -- "$old"
  done
}

# ── Houses (TASK-2129) ────────────────────────────────────────────────────
# HOUSES capped agent containers (default 2; 0 = none), each its own Compose
# service house-h<N> on the agent-bridge image, sharing the bridge's
# workspace and session volumes. A bot moves in with its self_house tool; an
# emptied house restarts itself. Each house publishes its preview (Vite +
# Hono from a task worktree, `house-preview`) on its own host port, so the
# preview origin is the tenant's own scheme and host with that port.
# Desired files are disposable; only the shared reconciler publishes them into
# deploy/.generated/<tenant> after checking live identity and occupancy.
HOUSES="${HOUSES:-2}"
[[ "$HOUSES" =~ ^[0-9]{1,2}$ ]] && (( 10#$HOUSES <= 16 )) || die "HOUSES must be 0–16 (got: $HOUSES)"
HOUSES=$((10#$HOUSES))
HOUSES_DIR="$HERE/.generated/$TENANT_NAME"
HOUSES_COMPOSE_FILE="$HOUSES_DIR/houses.compose.yml"
HOUSES_POOL_FILE="$HOUSES_DIR/houses.json"
HOUSES_JOURNAL_FILE="$HOUSES_DIR/house-reconcile-state.json"
# Durable copies of the desired overlays `up` starts core services from, one
# directory per content hash (see `up`).
APPLIED_HOUSES_DIR="$HOUSES_DIR/applied"
HOUSES_SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/bawthub-houses.XXXXXX")"
# Any exit (set -e included) also ends a progress heartbeat (TASK-2893). The
# heartbeat holds this script's output open, and its "is bootstrap still
# running" check can't see an exit until the caller reaps us.
trap '[[ -z "${HEARTBEAT_PID:-}" ]] || kill -KILL "$HEARTBEAT_PID" 2>/dev/null || true; rm -rf "$HOUSES_SCRATCH"' EXIT
DESIRED_HOUSES_COMPOSE_FILE="$HOUSES_SCRATCH/houses.compose.yml"
DESIRED_HOUSES_POOL_FILE="$HOUSES_SCRATCH/houses.json"
host_memory_mib() { # REPLY = the Docker host's memory in MiB, or empty if unknown
  local bytes meminfo="${BOOTSTRAP_MEMINFO:-/proc/meminfo}" # override: tests only
  # On Linux the Docker host is this host; elsewhere (Docker Desktop) ask Docker.
  if [[ -r "$meminfo" ]]; then
    bytes=$(( $(awk '/^MemTotal:/ {print $2}' "$meminfo") * 1024 ))
  else
    bytes="$(docker info --format '{{.MemTotal}}' 2>/dev/null)" || bytes=""
  fi
  REPLY=""
  # An if, not a bare &&: an unknown reading must not trip errexit.
  if [[ "$bytes" =~ ^[0-9]+$ && "$bytes" -gt 0 ]]; then
    REPLY=$(( bytes / 1048576 ))
  fi
}
house_memory_default() { # each house: half the Docker host's memory, 2–4 GiB
  # A cap is a ceiling, not a reservation: it stops one house starving the
  # tenant. A bot plus a BawtHub preview (Vite's first dependency bundle)
  # peaks near 3 GB, so the cap is not split across the houses.
  local mib
  host_memory_mib
  [[ -n "$REPLY" ]] || { REPLY=3072m; return; }
  mib=$(( REPLY / 2 ))
  (( mib < 2048 )) && mib=2048
  (( mib > 4096 )) && mib=4096
  REPLY="${mib}m"
}
# Each house starts its occupant's preview by itself (TASK-2135). The idle
# stack already uses about 3 GB and a preview's first Vite bundle about 3 GB
# more, so on a smaller host an automatic preview runs the whole tenant out of
# memory. HOUSE_PREVIEW=auto (default) turns it on from 6 GiB of host memory.
HOUSE_PREVIEW_MIN_MIB=6144
house_preview_mode() { # REPLY = on|off; resolved once per run
  if [[ -n "${HOUSE_PREVIEW_RESOLVED:-}" ]]; then REPLY="$HOUSE_PREVIEW_RESOLVED"; return; fi
  house_preview_resolve; HOUSE_PREVIEW_RESOLVED="$REPLY"
}
house_preview_resolve() {
  case "${HOUSE_PREVIEW:-auto}" in
    on|off) REPLY="$HOUSE_PREVIEW" ;;
    auto)
      host_memory_mib
      if [[ -n "$REPLY" ]] && (( REPLY < HOUSE_PREVIEW_MIN_MIB )); then
        log "houses: previews off, host has ${REPLY} MiB (< ${HOUSE_PREVIEW_MIN_MIB}; set HOUSE_PREVIEW=on to force)"
        REPLY=off
      else
        REPLY=on
      fi ;;
    *) die "HOUSE_PREVIEW must be auto, on or off (got: $HOUSE_PREVIEW)" ;;
  esac
}
# Too little memory for voice (VOICE_MIN_MIB, in the shared rules): it starts
# off, as install.sh does for a first install; VOICE_LOW_MEMORY=1 forces it on.
if [[ "$VOICE" == pocket && "${VOICE_LOW_MEMORY:-0}" != 1 && "${GPU:-0}" != 1 && -z "${MOSHI_TTS_URL:-}" ]]; then
  host_memory_mib
  if [[ -n "$REPLY" ]] && (( REPLY < VOICE_MIN_MIB )); then
    log "voice skipped: not enough memory for voice replies (host has ${REPLY} MiB, needs ${VOICE_MIN_MIB}); set VOICE_LOW_MEMORY=1 to force"
    VOICE=off
  fi
fi
# The app's own origin rule (llm-bawt agent_bridge.house_pool._origin), checked
# here so a pool the app would refuse fails the install, not silently at
# runtime: bare lowercase http(s), RFC hostname, port 1–65535 written without
# leading zeros, default port omitted. REPLY = host[:port], for duplicates.
house_origin_ok() {
  local label o_scheme o_host o_port labels
  [[ "$1" =~ ^(https?)://([a-z0-9.-]{1,253})(:([1-9][0-9]{0,4}))?$ ]] || return 1
  o_scheme="${BASH_REMATCH[1]}"; o_host="${BASH_REMATCH[2]}"; o_port="${BASH_REMATCH[4]}"
  if [[ -n "$o_port" ]]; then
    (( o_port <= 65535 )) || return 1
    [[ "$o_scheme:$o_port" != "http:80" && "$o_scheme:$o_port" != "https:443" ]] || return 1
  fi
  [[ "$o_host" != .* && "$o_host" != *. && "$o_host" != *..* ]] || return 1
  IFS=. read -r -a labels <<< "$o_host"
  for label in "${labels[@]}"; do
    [[ "$label" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || return 1
  done
  REPLY="$o_host${o_port:+:$o_port}"
}
render_houses() {
  local scheme host port base template i id origin hport mem tmp_c tmp_p sep="" seen=""
  local port_slot='{port}' id_slot='{id}'
  [[ "$AGENT_ORIGIN" =~ ^(https?)://([A-Za-z0-9.-]+)(:[0-9]{1,5})?/?$ ]] || \
    die "AGENT_ORIGIN must be a bare http(s) origin to derive house preview origins (got: $AGENT_ORIGIN)"
  scheme="${BASH_REMATCH[1]}"; host="${BASH_REMATCH[2],,}"
  # Built-in HTTPS covers the main address only; house previews stay plain
  # HTTP on their own ports unless a template names TLS origins.
  [[ "$HTTPS" != "1" ]] || scheme=http
  base="${HOUSE_PREVIEW_PORT_BASE:-3101}"
  [[ "$base" =~ ^[0-9]{1,5}$ ]] && (( 10#$base >= 1024 && 10#$base + HOUSES - 1 <= 65535 )) || \
    die "HOUSE_PREVIEW_PORT_BASE must leave room for $HOUSES ports in 1024–65535"
  base=$((10#$base))
  # An operator with a TLS proxy can name each preview, e.g.
  # https://{id}.preview.example.com, and forward it to the house's {port}.
  template="${HOUSE_PREVIEW_ORIGIN_TEMPLATE:-}"
  [[ -n "$template" ]] || template="${scheme}://${host}:${port_slot}"
  if [[ -n "${HOUSE_MEMORY:-}" ]]; then
    [[ "$HOUSE_MEMORY" =~ ^[1-9][0-9]*[mMgG]$ ]] || die "HOUSE_MEMORY must be like 3g or 2560m (got: $HOUSE_MEMORY)"
    mem="$HOUSE_MEMORY"
  else
    house_memory_default; mem="$REPLY"
  fi
  local preview preview_auth
  house_preview_mode; preview="$REPLY"
  # A preview is a whole frontend that the house's bot can change, and the bot
  # can read whatever it is given. So it gets a database login of its own with
  # few rights, and no service token (TASK-4024, see write_secret_files).
  local preview_env="" preview_mounts="" name target
  if [[ "$preview" == on ]]; then
    preview_env=$'\n      - DATABASE_URL_FILE=/run/secrets/DATABASE_URL'
    preview_env+=$'\n      - BAWTHUB_PREVIEW_GATE_FILE=/run/secrets/PREVIEW_GATE'
    for name in PREVIEW_DATABASE_URL PREVIEW_GATE_@HOUSE@; do
      target=PREVIEW_GATE; [[ "$name" != PREVIEW_DATABASE_URL ]] || target=DATABASE_URL
      preview_mounts+="
      - type: bind
        source: $TENANT_SECRET_FILES_DIR/$name
        target: /run/secrets/$target
        read_only: true
        bind:
          create_host_path: false"
    done
  fi
  # A preview can't check a sign-in itself: that needs the session table. The
  # gate admits people through the main site and names them in a header it
  # alone sets. An open preview knows nobody: trusted-lan lets a visitor pick
  # a user, as on the main site, and signin does not.
  if [[ "$BAWT_HOUSE_PREVIEW_GATE" == on ]]; then preview_auth="trusted anonymous"
  elif [[ "$ACCESS" == signin ]]; then preview_auth="untrusted anonymous"
  else preview_auth="untrusted selected-subject"; fi
  local tools_env="" tools_network=""
  if [[ "$AGENT_TOOLS" == "1" ]]; then
    tools_network=$'\n    networks: [default, tools]'
    tools_env=$'\n      - CRAWL4AI_API_TOKEN_FILE=/run/bridge-tokens/crawl4ai'
  fi
  tmp_c="$DESIRED_HOUSES_COMPOSE_FILE"
  tmp_p="$DESIRED_HOUSES_POOL_FILE"
  {
    echo "# Generated by deploy/bootstrap.sh from HOUSES=$HOUSES; do not edit (re-run bootstrap)."
    echo "services:"
    echo "  app:"
    echo "    environment:"
    # Always mount the canonical directory, even for zero houses. Never bind
    # disposable scratch; zero is a configured empty pool, not unconfigured.
    echo "      - BAWT_HOUSE_POOL_FILE=/run/llm-bawt-house-pool/houses.json"
    echo "    volumes:"
    echo "      - \"$HOUSES_DIR:/run/llm-bawt-house-pool:ro\""
  } > "$tmp_c"
  printf '{"houses": [' > "$tmp_p"
  for ((i = 1; i <= HOUSES; i++)); do
    id="h$i"; hport=$((base + i - 1))
    for port in "${FRONTEND_PORT:-3000}" "${SERVICE_PORT:-8642}" "${MCP_PORT:-8001}" ${HTTPS_PORT:+"$HTTPS_PORT"}; do
      (( 10#$port != hport )) || die "house $id preview port $hport collides with a tenant service port"
    done
    origin="${template//"$port_slot"/$hport}"; origin="${origin//"$id_slot"/$id}"
    house_origin_ok "$origin" || \
      die "house $id preview origin must be a bare lowercase http(s) origin, default port omitted (got: $origin)"
    [[ " $seen " != *" ${REPLY} "* ]] || \
      die "house $id preview origin $origin repeats another house's; use {id} or {port} in HOUSE_PREVIEW_ORIGIN_TEMPLATE"
    seen+=" $REPLY"
    printf '%s{"id": "%s", "harness": "claude-code", "origin": "%s", "memory": "%s"}' \
      "$sep" "$id" "$origin" "$mem" >> "$tmp_p"
    sep=", "
    cat >> "$tmp_c" <<EOF
  house-$id:
    image: \${AGENT_BRIDGE_IMAGE_REF}
    container_name: \${TENANT_NAME:-bawthub}-house-$id
    dns_search: ["."]$tools_network
    logging: {driver: json-file, options: {max-size: "10m", max-file: "3"}}
    extra_hosts: ["host.docker.internal:host-gateway"]
    # As in the main bridge: root only until the broker secret is read (TASK-4897).
    user: "0"
    entrypoint: ["/usr/local/bin/python3", "-I", "/usr/local/libexec/start-bridge.py"]
    command: ["/app/.venv/bin/python", "-m", "claude_code_bridge"]
    init: true
    mem_limit: $mem
    # Read-only root: a restart empties every container-local write (TASK-2080).
    # Scratch is owned by the published image's bridge user (uid/gid 1000).
    read_only: true
    tmpfs:
      - /tmp:size=512m,mode=1777
      - /home/bridge/.cache:size=512m,uid=1000,gid=1000,mode=0755
      - /home/bridge/.config:size=16m,uid=1000,gid=1000,mode=0700
      - /home/bridge/.codex:size=64m,uid=1000,gid=1000,mode=0755
      - /home/bridge/.npm:size=256m,uid=1000,gid=1000,mode=0755
    environment:
      - BAWT_HOUSE=$id
      - LLM_BAWT_API_URL=http://app:8642
      - LLM_BAWT_SERVICE_HOST=app
      - REDIS_URL=\${REDIS_URL:-redis://redis:6379/0}
      - CLAUDE_CODE_BAWTHUB_MCP_URL=http://app:8001/mcp
      - ENABLE_TOOL_SEARCH=true
      - CLAUDE_CODE_SKILLS_PATH=/opt/bawthub/skills
      - SKILL_SOURCES_CURRENT=/var/lib/bawthub/skill-sources/current$tools_env
      - GIT_CONFIG_COUNT=5
      - GIT_CONFIG_KEY_0=credential.https://github.com.helper
      - GIT_CONFIG_VALUE_0=bawthub
      - GIT_CONFIG_KEY_1=credential.https://github.com.useHttpPath
      - GIT_CONFIG_VALUE_1=true
      - GIT_CONFIG_KEY_2=url.https://github.com/.insteadOf
      - "GIT_CONFIG_VALUE_2=git@github.com:"
      - GIT_CONFIG_KEY_3=safe.directory
      - GIT_CONFIG_VALUE_3=/home/bridge/dev/bawthub
      - GIT_CONFIG_KEY_4=safe.directory
      - GIT_CONFIG_VALUE_4=/home/bridge/dev/llm-bawt
      - BRIDGE_GIT_CREDENTIAL_TOKEN_FILE=/run/bridge-tokens/git-credential
      - BRIDGE_BOT_SECRETS_TOKEN_FILE=/run/bridge-tokens/bot-secrets
      # pnpm's default home (~/.local/share/pnpm) is on the read-only root.
      # Keep its store on the persistent dev volume, where node_modules lives,
      # so installs hardlink and survive a restart.
      - PNPM_HOME=/home/bridge/.cache/pnpm
      - npm_config_store_dir=/home/bridge/dev/.pnpm-store
      # Preview frontend: the house itself serves its occupant's newest
      # BawtHub task worktree (or a no-preview page) and brings it back after
      # a restart (TASK-2135).
      - BAWT_HOUSE_PREVIEW=$preview
      - BAWT_HOUSE_PREVIEW_GATE=$BAWT_HOUSE_PREVIEW_GATE
      - BAWTHUB_LLM_URL=http://app:8642
      - TENANT_NAME=\${TENANT_NAME:-bawthub}
      - AGENT_ORIGIN=$origin
      - BAWTHUB_AUTH_SESSIONS=off
      - BAWTHUB_IDENTITY_HEADERS=${preview_auth% *}
      - BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY=${preview_auth#* }$preview_env
      # The bridge's llm-bawt API key (TASK-2380); a house is a bridge caller.
      - LLM_BAWT_API_KEY_FILE=/run/llm-bawt-api-key/api-key
    volumes:${preview_mounts//@HOUSE@/$id}
      - type: bind
        source: $TENANT_SECRET_FILES_DIR/BRIDGE_CLAUDE_TOKEN_SECRET
        target: /run/bawt-root/bridge-token-secret
        read_only: true
        bind:
          create_host_path: false
      - bridge-claude:/home/bridge/.claude
      - bridge-dev:/home/bridge/dev
      # TASK-2902: the system's source, as in the main bridge.
      - type: bind
        source: $SOURCE_CHECKOUTS_DIR/bawthub
        target: /home/bridge/dev/bawthub
        bind:
          create_host_path: false
      - type: bind
        source: $SOURCE_CHECKOUTS_DIR/llm-bawt
        target: /home/bridge/dev/llm-bawt
        bind:
          create_host_path: false
      - api-key-bridge:/run/llm-bawt-api-key:ro
      - bridge-tokens:/run/bridge-tokens:ro
      - skill-sources:/var/lib/bawthub/skill-sources:ro
EOF
    if [[ "$MODE" == "dev" ]]; then
      cat >> "$tmp_c" <<EOF
      - \${DEV_SOURCE_DIR}/src:/app/src
      - \${DEV_SOURCE_DIR}/pyproject.toml:/app/pyproject.toml:ro
      - \${DEV_SOURCE_DIR}/README.md:/app/README.md:ro
      - \${DEV_SOURCE_DIR}/LICENSE:/app/LICENSE:ro
      - \${BRIDGE_SSH_KEY_DIR}:/home/bridge/.ssh:ro
EOF
    else
      # The agent bridge's host-access identity and trust (TASK-2520).
      cat >> "$tmp_c" <<EOF
      - bridge-ssh:/home/bridge/.ssh
EOF
    fi
    cat >> "$tmp_c" <<EOF
    ports:
      - "$hport:5173"
    depends_on:
      redis:
        condition: service_healthy
      # Healthy, not just started: the house writes its MCP settings (the
      # Crawl4AI bearer the app exports at startup) once at boot.
      app:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "/usr/bin/setpriv", "--reuid=bridge", "--regid=bridge", "--clear-groups", "/usr/bin/curl", "-q", "-fsS", "http://localhost:8681/health"]
      interval: 15s
      timeout: 5s
      retries: 3
    restart: unless-stopped
EOF
  done
  printf ']}\n' >> "$tmp_p"
  chmod 0644 "$tmp_p" "$tmp_c"
}
render_houses

# ── 2. Compute the -f file list from the composition matrix ────────────────
FILES=("-f" "$COMPOSE_DIR/docker-compose.base.yml")
if [[ "$EXTERNAL_DB" == "1" ]]; then
  FILES+=("-f" "$COMPOSE_DIR/docker-compose.external-postgres.yml")
  log "postgres: EXTERNAL ($EXTERNAL_POSTGRES_HOST) — local pgvector dropped"
else
  FILES+=("-f" "$COMPOSE_DIR/docker-compose.localdb.yml")
  log "postgres: LOCAL (in-stack pgvector)"
fi
if [[ -n "${EMBED_IMAGE:-}" ]]; then
  FILES+=("-f" "$COMPOSE_DIR/docker-compose.embeddings.yml")
  log "embeddings: LOCAL CPU sidecar ($EMBED_IMAGE)"
else
  log "embeddings: none — memory degrades to non-vector search (set EMBED_IMAGE to enable vector search)"
fi
if [[ -n "${DOCCONV_IMAGE_REF:-}" ]]; then
  FILES+=("-f" "$COMPOSE_DIR/docker-compose.docconv.yml")
  log "PDF converter: on ($DOCCONV_IMAGE_REF)"
fi
case "$VOICE" in
  pocket)
    FILES+=("-f" "$COMPOSE_DIR/docker-compose.voice.yml")
    if [[ "$GPU" == "1" ]]; then
      # cpu-stt stays beside Moshi STT for its Whisper final pass (TASK-3568);
      # moshi-gpu.yml comes after it, so Moshi serves the live microphone words.
      [[ -z "${CPU_STT_IMAGE_REF:-}" ]] || FILES+=("-f" "$COMPOSE_DIR/docker-compose.cpu-stt.yml")
      FILES+=("-f" "$COMPOSE_DIR/docker-compose.moshi-gpu.yml")
      log "voice: local CPU Pocket preset + GPU Moshi voices and microphone input ($MOSHI_IMAGE_REF)"
      if [[ -n "${WHISPER_IMAGE_REF:-}" ]]; then
        FILES+=("-f" "$COMPOSE_DIR/docker-compose.whisper-gpu.yml")
        log "voice: Whisper large-v3-turbo re-reads finished speech on the GPU ($WHISPER_IMAGE_REF)"
      elif [[ -n "${CPU_STT_IMAGE_REF:-}" ]]; then
        log "voice: Whisper re-reads finished speech on CPU"
      fi
    elif [[ -n "${CPU_STT_IMAGE_REF:-}" ]]; then
      FILES+=("-f" "$COMPOSE_DIR/docker-compose.cpu-stt.yml")
      log "voice: local CPU Pocket preset + Vosk English microphone input"
      if [[ "${MAC_NATIVE_STT:-0}" == 1 && "$(uname -s)" == Darwin &&
            "$(docker info --format '{{.OperatingSystem}}' 2>/dev/null)" == *"Docker Desktop"* ]]; then
        native_stt_helper="$HERE/../services/moshi-server/native_stt/launch_agent.py"
        native_stt_action=status
        [[ "$ACTION" != up ]] || native_stt_action=install
        if NATIVE_STT_PORT="$(python3 "$native_stt_helper" "$native_stt_action" "$TENANT_NAME")" && [[ "$NATIVE_STT_PORT" =~ ^[0-9]{1,5}$ ]]; then
          export NATIVE_STT_PORT
          FILES+=("-f" "$COMPOSE_DIR/docker-compose.native-stt.yml")
          log "voice: native Apple Silicon Kyutai STT with Vosk fallback"
        elif [[ "$ACTION" == up ]]; then
          log "voice: native Apple Silicon STT unavailable; keeping Vosk"
        fi
      fi
    else
      log "voice: local CPU Pocket preset (text-in / voice-out; add CPU_STT_IMAGE_REF for microphone input)"
    fi
    ;;
  live)
    FILES+=("-f" "$COMPOSE_DIR/docker-compose.voice.yml" "-f" "$COMPOSE_DIR/docker-compose.voice-live.yml")
    log "voice: calls through a live speech model only (no local TTS/STT)"
    ;;
  external)
    FILES+=("-f" "$COMPOSE_DIR/docker-compose.external-voice.yml")
    log "voice: external backend (no local TTS/STT)"
    ;;
  off) log "voice: disabled" ;;
esac
# Voice turned off (or changed) on a rerun: remove this project's voice
# containers the merged files no longer define, which Compose leaves running.
remove_voice_leftovers() {
  local svc ids="" kept=" "
  if [[ "$VOICE" == pocket ]]; then
    kept+="pocket-tts voice-backend "
    if [[ "$GPU" == "1" ]]; then kept+="tts stt "; fi
    if [[ "$GPU" == "1" && -n "${WHISPER_IMAGE_REF:-}" ]]; then kept+="stt-final "; fi
    if [[ -n "${CPU_STT_IMAGE_REF:-}" ]]; then kept+="cpu-stt "; fi
  fi
  [[ "$VOICE" != live ]] || kept+="voice-backend "
  for svc in pocket-tts voice-backend cpu-stt tts stt stt-final; do
    [[ "$kept" == *" $svc "* ]] && continue
    ids+=" $(docker ps -aq --filter "label=com.docker.compose.project=$TENANT_NAME" \
      --filter "label=com.docker.compose.service=$svc")"
  done
  ids="$(printf '%s' "$ids" | xargs)"
  [[ -n "$ids" ]] || return 0
  log "voice: removing this project's voice containers that VOICE=$VOICE no longer runs"
  # shellcheck disable=SC2086
  docker rm -f $ids >/dev/null || die "could not remove the voice containers ($ids); remove them by hand and rerun"
}
if [[ -n "${LLM_BAWT_PEER_PORT:-}" ]]; then
  # Install peering was retired; another install is reached as an MCP server in Settings.
  log "peers: LLM_BAWT_PEER_PORT is retired and ignored; no peer listener is published"
fi
if [[ "$TENANT_OPS" == "1" ]]; then
  FILES+=("-f" "$COMPOSE_DIR/docker-compose.ops.yml")
else
  log "ops: disabled (TENANT_OPS=0) — no ops runner, no Docker socket mount"
fi

# Owner-initiated updates (TASK-2924): a per-user launchd agent (macOS) or
# systemd user path unit (Linux) runs deploy/update-runner.sh when Settings ›
# Updates drops a release version into $UPDATE_RUNNER_DIR/spool/requests. The runner
# runs that release's installer with `update` on this computer, outside the
# containers it restarts. UPDATE_RUNNER=0 removes it; without launchd or a
# systemd user manager, Settings shows the update command instead.
UPDATE_RUNNER="${UPDATE_RUNNER:-1}"
[[ "$UPDATE_RUNNER" == "0" || "$UPDATE_RUNNER" == "1" ]] || die "UPDATE_RUNNER must be 0 or 1"
UPDATE_RUNNER_DIR="$(dirname "$MANIFEST")/.update-runner"
UPDATE_RUNNER_LABEL="com.bawthub.update-runner.$TENANT_NAME"
UPDATE_RUNNER_UNIT="bawthub-update-runner-$TENANT_NAME"
update_runner_files() { # the files that start the runner on this platform
  if [[ "$(uname -s)" == Darwin ]]; then
    printf '%s\n' "$HOME/Library/LaunchAgents/$UPDATE_RUNNER_LABEL.plist"
  else
    printf '%s\n' "$HOME/.config/systemd/user/$UPDATE_RUNNER_UNIT.path" \
      "$HOME/.config/systemd/user/$UPDATE_RUNNER_UNIT.service"
  fi
}
xml_escape() { local s="$1"; s="${s//&/&amp;}"; s="${s//</&lt;}"; s="${s//>/&gt;}"; printf '%s' "$s"; }
# What the app may read about the runner. A free HTTPS name adds its name
# service (TASK-3040), so Settings can check a new name and ask to rename.
runner_json() {
  local api=""
  if [[ "${HTTPS_DNS_PROVIDER:-}" == dns_bawthub && -f "${BAWTHUB_LAN_IDENTITY_FILE:-}" ]]; then
    api="$(sed -n '1p' "$BAWTHUB_LAN_IDENTITY_FILE" 2>/dev/null || true)"
    [[ "$api" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$ ]] || api=""
  fi
  printf '{"schema":"bawthub.update-runner/v1","platform":"%s"%s}\n' "$1" "${api:+,\"lan_name_api\":\"$api\"}"
}
# Replace $1 with stdin only when it changed; exit 0 = changed.
write_if_changed() {
  local tmp="$1.tmp.$$"
  mkdir -p "$(dirname "$1")"
  cat > "$tmp"
  if [[ -f "$1" ]] && cmp -s "$tmp" "$1"; then rm -f "$tmp"; return 1; fi
  mv -f "$tmp" "$1"
}
remove_update_runner() {
  local present=0 f
  while IFS= read -r f; do [[ -f "$f" ]] && present=1; done < <(update_runner_files)
  (( present )) || { rm -f "$UPDATE_RUNNER_DIR/public/runner.json"; return 0; }
  if [[ "$(uname -s)" == Darwin ]]; then
    launchctl bootout "gui/$(id -u)/$UPDATE_RUNNER_LABEL" >/dev/null 2>&1 || true
  elif command -v systemctl >/dev/null 2>&1; then
    systemctl --user disable --now "$UPDATE_RUNNER_UNIT.path" >/dev/null 2>&1 || true
  fi
  while IFS= read -r f; do rm -f "$f"; done < <(update_runner_files)
  rm -f "$UPDATE_RUNNER_DIR/public/runner.json"
}
install_update_runner() {
  local install_dir state="$UPDATE_RUNNER_DIR" kind changed=0 bash_bin
  install_dir="$(cd "$HERE/.." && pwd -P)"
  bash_bin="$(command -v bash)"
  # Only spool/ (writable) and public/ (read-only) are mounted into the
  # frontend; this folder's root (the runner, its lock and log) never is.
  mkdir -p "$state/spool/incoming" "$state/spool/requests" "$state/public" || return 1
  chmod 755 "$state/spool" "$state/public"
  # The frontend container (its own uid) writes requests through its bind
  # mount, which never walks this folder's path. Other accounts on this
  # computer can't reach the spool at all (TASK-3040: a request can rename).
  chmod 700 "$state"
  chmod 1777 "$state/spool/incoming" "$state/spool/requests"
  # A new inode, so a runner already executing keeps reading its own copy.
  cp "$HERE/update-runner.sh" "$state/runner.sh.tmp.$$" && chmod 755 "$state/runner.sh.tmp.$$" &&
    mv -f "$state/runner.sh.tmp.$$" "$state/runner.sh" || return 1
  if [[ "$(uname -s)" == Darwin ]]; then
    launchctl print "gui/$(id -u)" >/dev/null 2>&1 || return 1  # no GUI login session
    kind=launchd
    # Reloading stops a running job (with the update it started), and an
    # update reruns this very step: while the runner runs, keep the loaded
    # agent and its file as they are; the next `up` writes and reloads it.
    local runner_pid
    runner_pid="$(cat "$state/.running/pid" 2>/dev/null || true)"
    if [[ -n "$runner_pid" ]] && kill -0 "$runner_pid" 2>/dev/null &&
        launchctl print "gui/$(id -u)/$UPDATE_RUNNER_LABEL" >/dev/null 2>&1; then
      runner_json "$kind" | write_if_changed "$state/public/runner.json" || true
      chmod 644 "$state/public/runner.json"
      return 0
    fi
    write_if_changed "$HOME/Library/LaunchAgents/$UPDATE_RUNNER_LABEL.plist" <<EOF && changed=1
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(xml_escape "$UPDATE_RUNNER_LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$bash_bin")</string>
    <string>$(xml_escape "$state/runner.sh")</string>
    <string>$(xml_escape "$install_dir")</string>
    <string>$(xml_escape "$state")</string>
    <string>$(xml_escape "$MANIFEST")</string>
  </array>
  <key>QueueDirectories</key><array><string>$(xml_escape "$state/spool/requests")</string></array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(xml_escape "$PATH")</string>
    <key>HOME</key><string>$(xml_escape "$HOME")</string>
  </dict>
  <key>StandardOutPath</key><string>$(xml_escape "$state/runner.out")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$state/runner.out")</string>
</dict>
</plist>
EOF
    # Leave a loaded, unchanged agent alone.
    if (( changed )) || ! launchctl print "gui/$(id -u)/$UPDATE_RUNNER_LABEL" >/dev/null 2>&1; then
      launchctl bootout "gui/$(id -u)/$UPDATE_RUNNER_LABEL" >/dev/null 2>&1 || true
      launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/$UPDATE_RUNNER_LABEL.plist" || return 1
    fi
  elif command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
    kind=systemd
    local units="$HOME/.config/systemd/user"
    write_if_changed "$units/$UPDATE_RUNNER_UNIT.path" <<EOF && changed=1
[Unit]
Description=BawtHub $TENANT_NAME: start an update requested in Settings

[Path]
DirectoryNotEmpty=$state/spool/requests
Unit=$UPDATE_RUNNER_UNIT.service

[Install]
WantedBy=default.target
EOF
    write_if_changed "$units/$UPDATE_RUNNER_UNIT.service" <<EOF && changed=1
[Unit]
Description=BawtHub $TENANT_NAME: run an update requested in Settings

[Service]
Type=oneshot
# An update pulls images and restarts every container; never cut it short.
TimeoutStartSec=infinity
Environment="PATH=$PATH" "HOME=$HOME"
ExecStart="$bash_bin" "$state/runner.sh" "$install_dir" "$state" "$MANIFEST"
EOF
    (( changed == 0 )) || systemctl --user daemon-reload || return 1
    systemctl --user enable --now "$UPDATE_RUNNER_UNIT.path" >/dev/null 2>&1 || return 1
    # Keep the user manager (and this unit) running without a login session.
    loginctl enable-linger "$(id -un)" >/dev/null 2>&1 ||
      log "update runner: could not keep it running while you are logged out (loginctl enable-linger)"
  else
    return 1
  fi
  runner_json "$kind" | write_if_changed "$state/public/runner.json" || true
  chmod 644 "$state/public/runner.json"
}
# Databases from a backup with the key from before would make every saved login
# unreadable, so a restore that was cut off has to finish first.
if [[ "$ACTION" == up && -f "$(dirname "$MANIFEST")/.backup/restoring" ]]; then
  die "a restore from a backup didn't finish. bh backup status says how to finish it"
fi
if [[ "$MODE" == dev ]]; then
  :
elif [[ "$UPDATE_RUNNER" == 0 ]]; then
  [[ "$ACTION" != up ]] || remove_update_runner
elif [[ -d "$HERE/../.git" && ! -f "$HERE/../.bawthub-source" ]]; then
  # A Git checkout follows its branch, not a release: it updates from a terminal.
  [[ "$ACTION" != up ]] || remove_update_runner
elif [[ "$ACTION" == up ]] && ! install_update_runner; then
  rm -f "$UPDATE_RUNNER_DIR/public/runner.json"
  log "update runner: unavailable here (needs launchd or a systemd user session); Settings › Updates shows the update command"
fi
# A nightly backup that is on gets its schedule back after an uninstall that
# kept the data, and follows the installation if this changed it.
if [[ "$ACTION" == up && -f "$(dirname "$MANIFEST")/.backup/config" ]]; then
  BAWTHUB_DIR="$(cd "$HERE/.." && pwd -P)" TENANT_ENV="$MANIFEST" bash "$HERE/backup.sh" _schedule ||
    log "WARNING the nightly backup could not be scheduled (reason above). Run: bh backup on"
fi
if [[ "$MODE" != dev && -f "$UPDATE_RUNNER_DIR/public/runner.json" ]]; then
  export TENANT_UPDATE_RUNNER_DIR="$UPDATE_RUNNER_DIR"
  FILES+=("-f" "$COMPOSE_DIR/docker-compose.update-runner.yml")
  log "update runner: on (Settings › Updates can start an update)"
fi

# TENANT_OPS=0 on a rerun: Compose does not remove a service that left the
# file list, so stop and remove this project's own ops-reconciler (matched by
# project + service labels, nothing else). Its job workers are --rm and
# finish or die with it; the app's admissions then fail closed (unreachable).
remove_ops_runner() {
  local ids
  ids="$(docker ps -aq --filter "label=com.docker.compose.project=$TENANT_NAME" \
    --filter "label=com.docker.compose.service=ops-reconciler")"
  [[ -n "$ids" ]] || return 0
  log "ops: TENANT_OPS=0 — removing this project's ops-reconciler"
  # shellcheck disable=SC2086
  docker stop --time 30 $ids >/dev/null && docker rm $ids >/dev/null || \
    die "could not remove the ops-reconciler ($ids); stop it by hand and rerun"
}
if [[ "$AGENT_TOOLS" == "1" ]]; then
  FILES+=("-f" "$COMPOSE_DIR/docker-compose.agent-tools.yml")
  log "agent tools: Playwright MCP + Crawl4AI (CPU)"
else
  log "agent tools: disabled (AGENT_TOOLS=0) — no browser or crawl MCP"
fi
# AGENT_TOOLS=0 on a rerun: remove this project's two tool containers, which
# Compose leaves behind once their overlay leaves the file list.
remove_agent_tools() {
  local ids
  ids="$(for svc in playwright-mcp crawl4ai; do
    docker ps -aq --filter "label=com.docker.compose.project=$TENANT_NAME" \
      --filter "label=com.docker.compose.service=$svc"; done)"
  [[ -n "$ids" ]] || return 0
  log "agent tools: AGENT_TOOLS=0 — removing this project's playwright-mcp and crawl4ai"
  # shellcheck disable=SC2086
  docker rm -f $ids >/dev/null || die "could not remove the agent tool containers ($ids); remove them by hand and rerun"
}
if [[ "$HTTPS" == "1" ]]; then
  FILES+=("-f" "$COMPOSE_DIR/docker-compose.https.yml")
  if [[ "$HTTPS_DNS_PROVIDER" == dns_bawthub ]]; then
    FILES+=("-f" "$COMPOSE_DIR/docker-compose.https-managed.yml")
  fi
  log "https: $AGENT_ORIGIN (certificate via $HTTPS_DNS_PROVIDER; plain port ${FRONTEND_PORT:-3000} on this machine only)"
fi
# HTTPS_DOMAIN unset on a rerun: remove this project's TLS proxy and
# certificate service, which Compose leaves behind once their overlay leaves
# the file list. Their volumes (account, certificate) stay for a later re-enable.
remove_https() {
  local ids
  ids="$(for svc in https-edge https-acme; do
    docker ps -aq --filter "label=com.docker.compose.project=$TENANT_NAME" \
      --filter "label=com.docker.compose.service=$svc"; done)"
  [[ -n "$ids" ]] || return 0
  log "https: HTTPS_DOMAIN unset — removing this project's https-edge and https-acme"
  # shellcheck disable=SC2086
  docker rm -f $ids >/dev/null || die "could not remove the HTTPS containers ($ids); remove them by hand and rerun"
}
# Owner-authorized bot inspection (TASK-2523): off by default. It needs
# per-user sign-in, since the owner grants it from a signed-in session.
BOT_INSPECTION="${BOT_INSPECTION:-0}"
[[ "$BOT_INSPECTION" == "0" || "$BOT_INSPECTION" == "1" ]] || die "BOT_INSPECTION must be 0 or 1"
if [[ "$BOT_INSPECTION" == "1" ]]; then
  [[ "$ACCESS" == "signin" && "${BAWTHUB_AUTH_SESSIONS:-off}" == "on" && -n "${BAWTHUB_AUTH_URL:-}" ]] || \
    die "BOT_INSPECTION=1 needs ACCESS=signin with sign-in sessions on; set BOT_INSPECTION=0 or turn on sign-in"
  FILES+=("-f" "$COMPOSE_DIR/docker-compose.inspection.yml")
  log "bot inspection: on (the owner grants it in Settings → You → Account → Bot inspection)"
fi
# BOT_INSPECTION=0 on a rerun: remove this project's renderer and its
# one-shot socket init, which Compose leaves behind once the overlay leaves
# the file list. App and frontend drop the inspection settings on recreate.
remove_bot_inspection() {
  local ids="" found svc
  # Check each lookup: an empty list must mean "none", never "docker failed".
  for svc in inspection-renderer inspection-socket-init; do
    found="$(docker ps -aq --filter "label=com.docker.compose.project=$TENANT_NAME" \
      --filter "label=com.docker.compose.service=$svc")" || \
      die "could not list this project's $svc containers; check Docker and rerun"
    ids+="${found:+$found }"
  done
  ids="${ids% }"
  [[ -n "$ids" ]] || return 0
  log "bot inspection: BOT_INSPECTION=0 — removing this project's inspection renderer"
  # shellcheck disable=SC2086
  docker rm -f $ids >/dev/null || die "could not remove the inspection containers ($ids); remove them by hand and rerun"
}
if [[ "$MODE" == "dev" ]]; then
  FILES+=("-f" "$COMPOSE_DIR/docker-compose.dev.yml")
  [[ "$DEV_FRONTEND" != "1" ]] || FILES+=("-f" "$COMPOSE_DIR/docker-compose.dev-frontend.yml")
fi
# Dev frontend only: bring the node_modules volume up to the checkout's
# dependency inputs, then run "$@" in a one-shot frontend container. The
# running dev server is stopped first so two installs never share the volume.
dev_frontend_sync() {
  compose stop frontend >/dev/null 2>&1 || true
  DATABASE_URL="$FRONTEND_DATABASE_URL" compose run --rm --no-deps -T -e DATABASE_URL -e CHECKPOINT_DISABLE=1 \
    --entrypoint sh frontend scripts/dev-deps-sync.sh "$@"
}
# Published overlay is always last in the shared driver's Compose command.
# Bootstrap itself uses the candidate, including on a brand-new tenant.
PUBLISHED_FILES=("${FILES[@]}" "-f" "$HOUSES_COMPOSE_FILE")
FILES+=("-f" "$DESIRED_HOUSES_COMPOSE_FILE")
log "houses: $HOUSES (pool $HOUSES_POOL_FILE)"
log "MODE=$MODE TENANT_NAME=$TENANT_NAME VOICE=$VOICE files:${FILES[*]//-f /}"

# TASK-2842: anything that starts a container gets current secret files first
# (written here, not at load, so refused or dry-run commands provision nothing).
compose() {
  case "${1:-}" in up|run|create) write_secret_files ;; esac
  docker compose --project-name "$TENANT_NAME" "${FILES[@]}" "$@"
}

# `compose up -d --wait`, retried while Docker Desktop has not yet seen a
# folder this run just created (the fresh bot source clones) as a bind source.
# Docker Desktop picks new folders up one at a time and can take tens of
# seconds, so one retry is not enough: keep retrying for up to ~2 minutes.
# The wait also ends the moment one service reads unhealthy. On a busy computer
# where everything just started, one can miss a few checks and recover by itself,
# so an update gives it time for three more and looks once again (TASK-5087). A
# first install has its own retry (report_core_failure).
compose_up_wait() {
  local out attempt=1 max=8 delay=5 looked=0
  out="$(mktemp)"
  while true; do
    if compose up -d --wait "$@" 2>&1 | tee "$out"; then rm -f "$out"; return 0; fi
    if (( ! looked )) && [[ "${BAWTHUB_FIRST_INSTALL:-0}" != 1 ]] && grep -q ' is unhealthy$' "$out"; then
      looked=1
      log "a service is not answering yet; checking again in 45s…"
      sleep 45
      continue
    fi
    if ! grep -q 'bind source path does not exist' "$out" || (( attempt >= max )); then
      START_ERROR="$(grep -iE '^ *error|error response' "$out" | tail -n 1 || true)"
      rm -f "$out"; return 1
    fi
    log "Docker has not seen a new folder yet; waiting ${delay}s and retrying ($attempt of $((max - 1)))…"
    sleep "$delay"
    (( delay < 20 )) && delay=$((delay * 2))
    attempt=$((attempt + 1))
  done
}

# Published images without a registry login (release bundles). Each pinned
# ghcr.io/bawthub/<name>@sha256:<digest> keeps its manifest pin; only for this
# run it may resolve to the same name and digest on a loopback registry the
# installer serves from the bundle. Docker verifies the content against the
# digest, so the image is the published one byte for byte. Order per image:
#   1. the ghcr.io reference is already on this Docker host: use it;
#   2. the identical loopback copy is already here (an earlier bundle run): use it;
#   3. BAWTHUB_IMAGE_MIRROR=127.0.0.1:<port> is set: pull from it, then use it;
#   4. otherwise leave the ghcr.io reference for the normal pull.
# Only the exported variables for this process change; tenant.env does not.
# IMAGES_LOCAL_ONLY=1 afterwards means every resolved image is local, so the
# pull fetches only what is missing (third-party tags included).
# IMAGES_REFRESH_TAGS=1 means the pins were already here without a bundle (a
# settings change or repair): skip the pinned digests, which can't change and
# may need a login, but still refresh mutable tags from their registries.
IMAGES_LOCAL_ONLY=0
IMAGES_REFRESH_TAGS=0
MIRROR_RE='^(127\.0\.0\.1|localhost):[0-9]{1,5}$'
loopback_copy() { # $1=name $2=digest → REPLY = a local loopback ref with that digest
  local repo digest
  REPLY=""
  while read -r repo digest; do
    if [[ "$digest" == "$2" && "$repo" =~ ^(127\.0\.0\.1|localhost):[0-9]{1,5}/bawthub/$1$ ]]; then
      REPLY="$repo@$digest"
      return 0
    fi
  done < <(docker image ls --digests --format '{{.Repository}} {{.Digest}}' 2>/dev/null)
  return 1
}
resolve_published_images() {
  local images ref name digest key i resolved=0 missing_any=0
  local from=() to=()   # parallel arrays: Bash 3.2 (macOS) has no associative arrays
  [[ -z "$IMAGE_MIRROR" || "$IMAGE_MIRROR" =~ $MIRROR_RE ]] || \
    die "BAWTHUB_IMAGE_MIRROR must be 127.0.0.1:<port> or localhost:<port> (got: $IMAGE_MIRROR)"
  images="$(compose config --images 2>/dev/null)" || die "could not list the images this install uses"
  [[ "$TENANT_OPS" != "1" ]] || images+=$'\n'"$OPS_WORKER_IMAGE_REF"
  # A first install goes on without voice or agent tools when one of their
  # images won't download, but not for an image it needs anyway (TASK-5140).
  if [[ "${BAWTHUB_FIRST_INSTALL:-0}" == 1 ]]; then
    BAWTHUB_CORE_IMAGES="$(compose config --format json 2>/dev/null | python3 -I "$HERE/pull_progress.py" --core-images 2>/dev/null)" || BAWTHUB_CORE_IMAGES=""
    [[ "$TENANT_OPS" != "1" ]] || BAWTHUB_CORE_IMAGES+=$'\n'"$OPS_WORKER_IMAGE_REF"
    export BAWTHUB_CORE_IMAGES
  fi
  while IFS= read -r ref; do
    [[ "$ref" =~ ^ghcr\.io/bawthub/([a-z0-9._-]+)@(sha256:[0-9a-f]{64})$ ]] || continue
    name="${BASH_REMATCH[1]}" digest="${BASH_REMATCH[2]}"
    for i in ${from[@]+"${!from[@]}"}; do [[ "${from[$i]}" != "$ref" ]] || continue 2; done
    REPLY=""
    if docker image inspect "$ref" >/dev/null 2>&1; then
      REPLY="$ref"
    elif ! loopback_copy "$name" "$digest" && [[ -n "$IMAGE_MIRROR" ]]; then
      log "loading $name@${digest:7:12} from the release bundle…"
      pull_images --title "Loading from the release bundle:" "$IMAGE_MIRROR/bawthub/$name@$digest" || \
        die "the release bundle does not provide $ref (nothing started from it)"
      loopback_copy "$name" "$digest" || REPLY="$IMAGE_MIRROR/bawthub/$name@$digest"
    fi
    if [[ -z "$REPLY" ]]; then missing_any=1; REPLY="$ref"; fi
    [[ "$REPLY" == "$ref" ]] || resolved=1
    from+=("$ref"); to+=("$REPLY")
  done <<< "$images"
  (( missing_any )) || IMAGES_LOCAL_ONLY=1
  if (( ! resolved )) && [[ -z "$IMAGE_MIRROR" ]]; then
    # Every pin already on this host needs no registry login (TASK-2828).
    if (( IMAGES_LOCAL_ONLY )); then IMAGES_REFRESH_TAGS=1; fi
    return 0
  fi
  for key in APP_IMAGE_REF TENANT_FRONTEND_IMAGE_REF AGENT_BRIDGE_IMAGE_REF OPS_WORKER_IMAGE_REF \
             EMBED_IMAGE DOCCONV_IMAGE_REF POCKET_IMAGE_REF VOICE_BACKEND_IMAGE_REF CPU_STT_IMAGE_REF MOSHI_IMAGE_REF WHISPER_IMAGE_REF; do
    ref="${!key:-}"
    for i in ${from[@]+"${!from[@]}"}; do
      [[ -n "$ref" && "${from[$i]}" == "$ref" && "${to[$i]}" != "$ref" ]] || continue
      printf -v "$key" '%s' "${to[$i]}"
      export "${key?}"
      log "image: $key uses ${to[$i]} (pin unchanged: $ref)"
    done
  done
}

# Warn about secret values written into the manifest (provider keys belong in
# the app's encrypted store). The app image's checker reads the manifest on
# stdin and prints only file:line, the setting name and a finding code.
tenant_env_secret_check() {
  local out rc=0
  # shellcheck disable=SC2016
  out="$(compose run --rm --no-deps -T app python -c '
import sys
try:
    from llm_bawt.secret_guard import scan_env_text
except ImportError:
    sys.exit(3)
for finding in scan_env_text(sys.stdin.read(), "tenant.env"):
    print(finding)
' < "$MANIFEST" 2>/dev/null)" || rc=$?
  case "$rc" in
    0) ;;
    3) log "manifest secret check: skipped (this app image has no llm_bawt.secret_guard)"; return 0 ;;
    *) log "WARNING manifest secret check could not run (exit $rc)"; return 0 ;;
  esac
  [[ -n "$out" ]] || return 0
  log "WARNING secret values in $MANIFEST (names only). Connect providers in the app, or move these into the tenant secrets directory, then remove them from the manifest:"
  while IFS= read -r line; do
    [[ -z "$line" ]] || log "  $line"
  done <<< "$out"
}

# step TEXT: a progress marker the installer shows; every other line is detail.
step() { log "@step $*"; }

# Seconds that only count up. Bash's SECONDS follows the computer's clock, so a
# jump (WSL correcting its time, a PC waking up) ended waits early (TASK-5036).
# macOS has no /proc/uptime and keeps SECONDS.
ticks() {
  local up=""
  { read -r up _ < /proc/uptime; } 2>/dev/null || true
  up="${up%%.*}"
  [[ "$up" =~ ^[0-9]+$ ]] || up=$SECONDS
  printf '%s' "$up"
}

# TASK-2893: long silent waits say what they wait on. @progress TEXT is a
# transient line the installer draws in place (an empty TEXT clears it). The
# installer sets BAWTHUB_PROGRESS_INTERVAL=2; a direct run reports every 30 s.
PROGRESS_INTERVAL="${BAWTHUB_PROGRESS_INTERVAL:-30}"
[[ "$PROGRESS_INTERVAL" =~ ^[1-9][0-9]*$ ]] || PROGRESS_INTERVAL=30
HEARTBEAT_PID=""
elapsed_text() { local s="$1"; if (( s >= 60 )); then printf '%dm%02ds' $((s / 60)) $((s % 60)); else printf '%ds' "$s"; fi; }
# heartbeat_start LABEL [DETAIL_FUNCTION]: from the first second, report
# "LABEL (elapsed)" until heartbeat_stop (TASK-3677: no silent gap);
# DETAIL_FUNCTION may print a short progress phrase.
heartbeat_start() {
  heartbeat_stop
  local label="$1" detail_fn="${2:-}" parent=$$ start; start="$(ticks)"
  (
    last=""
    while sleep 1; do
      kill -0 "$parent" 2>/dev/null || exit 0
      now=$(($(ticks) - start))
      [[ -z "$last" ]] || (( now - last >= PROGRESS_INTERVAL )) || continue
      last=$now; extra=""
      [[ -z "$detail_fn" ]] || extra="$("$detail_fn" 2>/dev/null || true)"
      log "@progress $label${extra:+: $extra} ($(elapsed_text "$now"))"
    done
  ) &
  HEARTBEAT_PID=$!
}
heartbeat_stop() {
  [[ -n "$HEARTBEAT_PID" ]] || return 0
  # SIGKILL: a SIGTERM ignored when we started (CI runners, some supervisors)
  # stays ignored in the subshell, and the wait would then never return.
  kill -KILL "$HEARTBEAT_PID" 2>/dev/null || true
  wait "$HEARTBEAT_PID" 2>/dev/null || true
  HEARTBEAT_PID=""
  log "@progress"
}
# Core-start progress: "N of M services ready, starting: a, b". Ready means
# running and healthy (or running with no healthcheck); M is core_services
# from the caller. TASK-3677: shown from the first second.
unhealthy_services() {
  local names ready total="${#core_services[@]}"
  local states core=" ${core_services[*]} "
  # "|"-separated: an empty Health field must not shift the columns. A one-shot
  # that exited 0 (service_completed_successfully) counts as ready.
  states="$(compose ps -a --format '{{.Service}}|{{.State}}|{{.Health}}|{{.ExitCode}}' 2>/dev/null | \
    awk -F'|' -v core="$core" 'core == "  " || index(core, " " $1 " ")')"
  ready="$(awk -F'|' '($2 == "running" && ($3 == "" || $3 == "healthy")) || ($2 == "exited" && $4 == "0")' <<< "$states" | grep -c . || true)"
  names="$(awk -F'|' '!(($2 == "running" && ($3 == "" || $3 == "healthy")) || ($2 == "exited" && $4 == "0")) {print $1}' <<< "$states" | sort | tr '\n' ' ')"
  # Core services Docker has not created yet are still starting too.
  local svc
  for svc in "${core_services[@]}"; do
    grep -q "^$svc|" <<< "$states" || names+="$svc "
  done
  names="$(tr ' ' '\n' <<< "$names" | grep . | sort | tr '\n' ' ')"
  names="${names% }"
  (( total > 0 )) || total="$(grep -c . <<< "$states" || true)"
  (( ready <= total )) || ready="$total"
  printf '%d of %d services ready' "${ready:-0}" "$total"
  [[ -n "$names" ]] || return 0
  printf ', '
  local mb have=0 want=0 voice=""
  # TASK-3674: a GPU voice worker's first start downloads its models; say so.
  for svc in $names; do
    mb="$(compose exec -T "$svc" sh -c '[ -n "$MOSHI_MODELS_DIR" ] && du -sm "$MOSHI_MODELS_DIR" | cut -f1' 2>/dev/null)" || continue
    [[ "$mb" =~ ^[0-9]+$ ]] || continue
    have="$mb"; voice=1
  done
  if [[ -n "$voice" ]]; then
    # Pinned sizes (docker-compose.moshi-gpu.yml): TTS ~4.2 GB + voices, STT ~2.4 GB, one shared volume.
    compose ps --services 2>/dev/null | grep -qx tts && want=$((want + 4430))
    compose ps --services 2>/dev/null | grep -qx stt && want=$((want + 2400))
    if (( want > 0 && have * 100 < want * 97 )); then
      printf 'downloading voice models (first install only): %d.%d of %d.%d GB' \
        $((have / 1000)) $((have % 1000 / 100)) $((want / 1000)) $((want % 1000 / 100))
    else
      printf 'voice models downloaded; preparing the GPU voice for this card (first start only, a few minutes)'
    fi
    return 0
  fi
  printf 'starting: %s' "${names// /, }"
}
# On a failed start, name each part that did not start, its own reason and what
# to do (@failed, @failed-next), with its log lines from this run as details.
explain_unhealthy() { # SERVICE...
  BAWTHUB_START_ERROR="${START_ERROR:-}" \
    python3 -I "$HERE/start_failure.py" "$TENANT_NAME" "$RUN_STARTED" "$@" || true
}
# First install only: did BawtHub's own core fail, not an optional part? Then
# print @core-failed, so the installer retries with the same settings before it
# turns anything off (TASK-4060). A service that is only "starting" or not yet
# created is waiting on something else and does not count. An unhealthy one is
# restarted, because `up --wait` fails at once while Docker still calls it that.
report_core_failure() {
  [[ "${BAWTHUB_FIRST_INSTALL:-0}" == 1 ]] || return 1
  local svc ids status health restarts code failed=() stuck=()
  for svc in "${core_services[@]}"; do
    case "$svc" in postgres|redis|app|frontend|agent-bridge|workspace) ;; *) continue ;; esac
    ids="$(compose ps -aq "$svc" 2>/dev/null | head -n 1)"
    [[ -n "$ids" ]] || continue
    IFS='|' read -r status health restarts code < <(docker inspect --format \
      '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}|{{.RestartCount}}|{{.State.ExitCode}}' "$ids" 2>/dev/null) || continue
    if [[ "$health" == unhealthy ]]; then failed+=("$svc"); stuck+=("$svc")
    elif [[ "$status" == restarting || "$status" == dead || ( "$status" == exited && "$code" != 0 ) ]] || (( ${restarts:-0} > 0 )); then
      failed+=("$svc")
    fi
  done
  (( ${#failed[@]} )) || return 1
  heartbeat_stop
  explain_unhealthy "${core_services[@]}"
  (( ${#stuck[@]} == 0 )) || compose restart "${stuck[@]}" >&2 || true
  log "@core-failed ${failed[*]}"
}
# pull_images [--missing] [--title TEXT] REF...: docker pull with @progress.
pull_images() { python3 -I "$HERE/pull_progress.py" "$@"; }

# Exit 0 when the tenant's Pocket worker is ready in cloning mode (TASK-2916).
# Runs in the voice backend, which knows the worker's address.
POCKET_CLONING_CHECK='
import sys, httpx
from bawthub.tts.settings.models import PocketSettings
from bawthub.tts.settings.store import get_store
url = get_store().get(PocketSettings).service_url.rstrip("/")
s = httpx.get(url + "/health", timeout=5).json()
sys.exit(0 if s.get("mode") == "cloning" and s.get("model_ready") is True and s.get("cloning_available") is True else 1)
'

# After an install starts, show where to go. Final markers for the installer
# (TASK-2507): @access <mode>, @ready <url>, then, while owner setup is
# unfinished, @setup-code-file <path>. The code itself is never logged.
announce_setup() {
  local state=""
  log "@access $ACCESS"
  # The frontend's effective session setting (compose defaults it to off).
  log "@sessions ${BAWTHUB_AUTH_SESSIONS:-off}"
  if [[ "$ACCESS" != "signin" ]]; then
    # A retained session override binds sign-in to its configured origin.
    if [[ "${BAWTHUB_AUTH_SESSIONS:-off}" != off && -n "${BAWTHUB_AUTH_URL:-}" ]]; then
      log "@ready ${BAWTHUB_AUTH_URL%/}"
      return 0
    fi
    if [[ "$HTTPS" == "1" ]]; then log "@ready $AGENT_ORIGIN"
    else log "@ready http://localhost:${FRONTEND_PORT:-3000}"; fi
    return 0
  fi
  log "@ready $BAWTHUB_AUTH_URL"
  state="$(curl -fsS --max-time 5 "http://localhost:${FRONTEND_PORT:-3000}/api/setup/owner" 2>/dev/null | \
    sed -n -E 's/.*"state":"([a-z]+)".*/\1/p')" || state=""
  [[ "$state" != "done" ]] || return 0
  # A frontend image older than the installer-held code ignores it and logs
  # its own; fall back to reading that one.
  local frontend_log
  frontend_log="$(compose logs --no-color --no-log-prefix frontend 2>/dev/null)" || frontend_log=""
  if [[ -n "${BAWTHUB_OWNER_SETUP_CODE:-}" && "$frontend_log" == *"BAWTHUB_OWNER_SETUP_CODE"* ]]; then
    log "sign-in: open $BAWTHUB_AUTH_URL/setup to create the owner account; the one-time code is in $OWNER_SETUP_CODE_FILE"
    log "@setup-code-file $OWNER_SETUP_CODE_FILE"
    return 0
  fi
  local code
  code="$(printf '%s\n' "$frontend_log" | sed -n -E 's/^.*(New setup code|Setup code): ([^[:space:]]+).*$/\2/p' | tail -n 1)" || code=""
  if [[ -n "$code" ]]; then
    log "sign-in: open $BAWTHUB_AUTH_URL/setup and enter setup code $code to create the owner account (it works once)"
  else
    log "sign-in: open $BAWTHUB_AUTH_URL/setup (no setup code found; reset a lost owner setup with the frontend's setup:reset script)"
  fi
}
reconcile_houses() {
  local settings="$HOUSES_SCRATCH/settings.json"
  # The driver starts houses itself, past the compose wrapper that writes the
  # files they mount. A plan writes nothing.
  [[ "${1:-}" != "--apply" ]] || write_secret_files
  # With previews off nothing listens on a house's preview port, so the
  # reconciler checks health and lease only.
  local preview
  house_preview_mode; preview="$REPLY"
  python3 - "$settings" "$TENANT_NAME" "$HOUSES_COMPOSE_FILE" \
    "$DESIRED_HOUSES_COMPOSE_FILE" "$HOUSES_POOL_FILE" \
    "$DESIRED_HOUSES_POOL_FILE" "$HOUSES_JOURNAL_FILE" "$preview" \
    docker compose --project-name "$TENANT_NAME" "${PUBLISHED_FILES[@]}" <<'PY'
import json
import sys

path, project, compose_file, desired_compose, pool, desired_pool, journal, preview, *command = sys.argv[1:]
with open(path, "w") as out:
    json.dump(dict(project=project, layout="rendered", compose_command=command,
                   compose_file=compose_file, desired_compose_file=desired_compose,
                   pool_file=pool, desired_pool_file=desired_pool,
                   journal_file=journal, preview_probe=preview == "on"), out)
PY
  HOUSES="$HOUSES" python3 "$HERE/house_reconcile_host.py" --settings "$settings" "$@"
}

# Applying a new release replaces the houses, which needs them empty. Ask before
# anything is downloaded or migrated: found later, the whole update rolls back,
# and does so again until the bot moves. Only a definite "a bot lives there"
# stops here; whatever else is wrong, reconcile_houses reports in its own step.
houses_check() {
  local taken house bots names="" where=""
  [[ -f "$HOUSES_POOL_FILE" && -n "$(compose ps -q --status running app 2>/dev/null || true)" ]] || return 0
  # As `up` does, without downloading: an install from a release bundle runs
  # that bundle's copy of the image, which is not a change.
  if ! docker image inspect "$AGENT_BRIDGE_IMAGE_REF" >/dev/null 2>&1 && \
      [[ "$AGENT_BRIDGE_IMAGE_REF" =~ ^ghcr\.io/bawthub/([a-z0-9._-]+)@(sha256:[0-9a-f]{64})$ ]] && \
      loopback_copy "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"; then
    export AGENT_BRIDGE_IMAGE_REF="$REPLY"
  fi
  taken="$(reconcile_houses 2>/dev/null | python3 -I -c '
import json, sys
for change in json.load(sys.stdin).get("changes", []):
    if change["action"] == "refuse" and "has a tenant" in change["reason"]:
        print(change["house"])
' 2>/dev/null)" || return 0
  [[ -n "$taken" ]] || return 0
  bots="$(compose exec -T app python -c '
from sqlalchemy import text
from llm_bawt.runtime_settings import RuntimeSettingsStore
from llm_bawt.utils.config import Config
with RuntimeSettingsStore(Config()).engine.connect() as conn:
    for house, slug in conn.execute(text("SELECT house, slug FROM bot_profiles WHERE house IS NOT NULL ORDER BY slug")):
        print(house, slug)
' 2>/dev/null || true)"
  while IFS= read -r house; do
    where+="${where:+, }$house"
    names+="$(awk -v h="$house" '$1 == h { printf ", %s", $2 }' <<< "$bots")"
  done <<< "$taken"
  names="${names#, }"; names="${names:-a bot}"
  die "this needs to replace $where, where $names lives. Ask that bot in chat to move out of its house, then try again"
}

# What would stop another release from starting here, asked before anything is
# downloaded. A stopped database is measured once it runs, in backup_databases.
update_check() {
  houses_check
  [[ -z "$(compose ps -q --status running postgres 2>/dev/null || true)" ]] || database_backup_plan
}

# ── 3-6. Act ───────────────────────────────────────────────────────────────
case "$ACTION" in
  houses)
    [[ $# == 1 || ( $# == 2 && ( "$2" == "--apply" || "$2" == "--check" ) ) ]] || die "use: houses [--apply | --check]"
    if [[ "${2:-}" == "--check" ]]; then update_check; else reconcile_houses "${@:2}"; fi
    ;;
  config)
    compose config "${@:2}"
    ;;
  down)
    # Use the published inventory when available, not an unapplied count edit.
    [[ ! -f "$HOUSES_COMPOSE_FILE" ]] || FILES=("${PUBLISHED_FILES[@]}")
    services="$(compose config --services)" || die "could not list services"
    down_services=()
    while IFS= read -r service; do
      [[ -z "$service" ]] || down_services+=("$service")
    done <<< "$services"
    (( ${#down_services[@]} > 0 )) || die "no services in merged config"
    compose stop "${down_services[@]}"
    compose rm -f "${down_services[@]}"
    ;;
  up)
    [[ ! -f "$BAWTHUB_MASTER_KEY_FILE" ]] || \
      log "legacy vault master key found at $BAWTHUB_MASTER_KEY_FILE; run ./bootstrap.sh import-vault to move its provider keys into the encrypted store"
    step "Checking your settings"
    log "validating merged config…"
    compose config >/dev/null || die "compose config failed — see error above"
    update_check
    # Record the access choice so a later rerun keeps it without ACCESS set.
    [[ -f "$ACCESS_FILE" && "$(< "$ACCESS_FILE")" == "$ACCESS" ]] || store_secret "$ACCESS" "$ACCESS_FILE"
    if [[ "${POSTGRES_PASSWORD_GENERATED:-0}" == "1" ]]; then
      store_secret "$LLM_BAWT_POSTGRES_PASSWORD" "$LLM_BAWT_POSTGRES_PASSWORD_FILE"
      log "local DB password: GENERATED → $LLM_BAWT_POSTGRES_PASSWORD_FILE (0600). Back it up with the database."
    fi
    provision_bridge_ssh
    if [[ "$IMAGE_SOURCE" == "local" ]]; then
      for ref in "$APP_IMAGE_REF" "$TENANT_FRONTEND_IMAGE_REF" "$AGENT_BRIDGE_IMAGE_REF" "${EMBED_IMAGE:-}" "${DOCCONV_IMAGE_REF:-}"; do
        [[ "$ref" == localhost/* ]] || continue
        docker image inspect "$ref" >/dev/null 2>&1 || \
          die "local image $ref is not on this Docker host (run deploy/build-local.sh here first)"
      done
      log "pulling published images (local builds are already present)…"
      compose pull --policy missing
    elif [[ "$MODE" == "prod" ]]; then
      step "Downloading BawtHub (a few GB the first time; this can take a while)"
      resolve_published_images
      log "pulling images…"
      # Pins already here without a bundle still refresh their mutable tags.
      if (( IMAGES_LOCAL_ONLY && ! IMAGES_REFRESH_TAGS )); then compose pull --policy missing
      else
        # TASK-2893: pull one image at a time so the installer can show
        # progress. Digest pins already here are skipped; tags are always
        # pulled (refreshing a moved tag). The final compose pull then only
        # fills anything compose resolves differently, normally nothing.
        pull_refs=()
        while IFS= read -r ref; do
          [[ -z "$ref" || "$ref" == localhost/* ]] || pull_refs+=("$ref")
        done < <(compose config --images 2>/dev/null | sort -u)
        [[ "$TENANT_OPS" != "1" || "$OPS_WORKER_IMAGE_REF" != ghcr.io/* ]] || pull_refs+=("$OPS_WORKER_IMAGE_REF")
        (( ${#pull_refs[@]} == 0 )) || pull_images --missing "${pull_refs[@]}" || die "could not download BawtHub's images"
        compose pull --policy missing
      fi
    fi
    if [[ "$TENANT_OPS" == "1" && "$OPS_WORKER_IMAGE_REF" == ghcr.io/* ]]; then
      docker image inspect "$OPS_WORKER_IMAGE_REF" >/dev/null 2>&1 || pull_images "$OPS_WORKER_IMAGE_REF" || \
        die "cannot pull OPS_WORKER_IMAGE_REF=$OPS_WORKER_IMAGE_REF"
    elif [[ "$TENANT_OPS" == "1" ]]; then
      docker image inspect "$OPS_WORKER_IMAGE_REF" >/dev/null 2>&1 || \
        die "local ops worker image $OPS_WORKER_IMAGE_REF is not on this Docker host"
    fi
    step "Getting the BawtHub source for your bots"
    sync_source_checkouts
    [[ "$TENANT_OPS" == "1" ]] || remove_ops_runner
    [[ "$AGENT_TOOLS" == "1" ]] || remove_agent_tools
    remove_voice_leftovers
    [[ "$HTTPS" == "1" ]] || remove_https
    [[ "$BOT_INSPECTION" == "1" ]] || remove_bot_inspection
    # Every `compose run app` bind-mounts the house pool directory. Create it
    # as this user first, or Docker creates it root-owned on a fresh install
    # and the pool file below can't be written.
    mkdir -p "$HOUSES_DIR"
    # Containers record their Compose file list in a label. The desired house
    # overlay lives in scratch that is deleted on exit, so start everything
    # from a durable copy of it instead (TASK-2523). Copies are named by
    # content and never rewritten, so a failed later run cannot change the
    # file an existing container's label names. The reconciler still
    # publishes the canonical overlay from scratch.
    applied_hash="$(content_hash "$DESIRED_HOUSES_COMPOSE_FILE")" || \
      die "could not hash $DESIRED_HOUSES_COMPOSE_FILE"
    APPLIED_HOUSES_COMPOSE_FILE="$APPLIED_HOUSES_DIR/$applied_hash/houses.compose.yml"
    if [[ ! -f "$APPLIED_HOUSES_COMPOSE_FILE" ]]; then
      mkdir -p "${APPLIED_HOUSES_COMPOSE_FILE%/*}" && \
        cp "$DESIRED_HOUSES_COMPOSE_FILE" "$APPLIED_HOUSES_COMPOSE_FILE.tmp" && \
        chmod 0644 "$APPLIED_HOUSES_COMPOSE_FILE.tmp" && \
        mv -f "$APPLIED_HOUSES_COMPOSE_FILE.tmp" "$APPLIED_HOUSES_COMPOSE_FILE" || \
        die "could not write $APPLIED_HOUSES_COMPOSE_FILE"
    fi
    FILES=("${FILES[@]/#"$DESIRED_HOUSES_COMPOSE_FILE"/$APPLIED_HOUSES_COMPOSE_FILE}")
    tenant_env_secret_check
    # Needs the app image (it reads the app-config volume) and must run before
    # the app first starts with these values.
    provision_app_secret_key
    provision_bridge_token_secret
    write_secret_files  # TASK-2842: now with the provisioned secrets
    if [[ "$MODE" == "dev" ]]; then
      # A fresh dev venv starts with the pinned image's dependencies. Reconcile
      # the worktree lock before starting either process; subsequent code-only
      # pushes use compose restart and never reinstall anything.
      compose run --rm --no-deps -T --entrypoint uv app \
        sync --locked --no-dev --extra mcp --extra service --extra search || \
        die "dev app dependency sync failed"
      # The bridge image already installed llm-bawt editable against /app/src.
      # Its source bind mount takes effect without rebuilding or reinstalling.
    fi
    # The app must not start against an old shared database. Provision and
    # migrate first, using the image's committed migration baseline. No schema
    # push, and no host Node/Postgres installation required.
    if [[ "$EXTERNAL_DB" != "1" ]]; then
      step "Starting the database"
      log "starting local PostgreSQL…"
      heartbeat_start "Waiting for the database to start"
      if ! compose_up_wait postgres; then
        heartbeat_stop
        explain_unhealthy postgres
        die "local PostgreSQL did not become healthy"
      fi
      heartbeat_stop
    fi
    # Planned before the check below, which creates a first install's frontend
    # database; copied after it, so data a failed migration left is refused
    # instead of copied.
    database_backup_plan; db_copies="$REPLY"
    app_db_env
    if [[ "$DEV_FRONTEND" == "1" ]]; then
      log "dev frontend: building from $DEV_FRONTEND_SOURCE_DIR and syncing its dependencies…"
      dev_frontend_sync true || die "dev frontend dependency sync failed (no app/frontend started)"
    fi
    log "checking database isolation before app startup…"
    # TASK-2842: the service env holds only DATABASE_URL_FILE; pass the URL by name.
    db_preflight="$(DATABASE_URL="$FRONTEND_DATABASE_URL" compose run --rm --no-deps -T --entrypoint node \
      -e DB_APP_HOST -e DB_APP_PORT -e DB_APP_USER -e DB_APP_PASSWORD \
      -e DB_APP_DATABASE -e DB_INIT_CREATE -e DATABASE_URL \
      frontend scripts/tenant-db-init.mjs)" || die "database preflight failed (no app/frontend started)"
    [[ -z "$db_preflight" ]] || printf '%s\n' "$db_preflight" >&2
    backup_databases "$db_copies"
    step "Preparing the database"
    # Going back after a newer release changed the database (TASK-3971): the
    # line is NOTHING_TO_MIGRATE in tenant-db-init.mjs. Older images never print it.
    if grep -q '^\[tenant-db\] nothing to migrate' <<< "$db_preflight"; then
      log "the database already has this version's migrations; keeping the newer version's changes"
    else
      log "deploying frontend migrations…"
      heartbeat_start "Updating the database"
      # The service env holds only DATABASE_URL_FILE; the Prisma CLI needs the
      # URL itself, passed by name to this removed one-shot (TASK-2842).
      # CHECKPOINT_DISABLE: no usage report to Prisma (docs/PRIVACY.md).
      DATABASE_URL="$FRONTEND_DATABASE_URL" compose run --rm --no-deps -e DATABASE_URL -e CHECKPOINT_DISABLE=1 \
        --entrypoint /app/node_modules/.bin/prisma frontend migrate deploy || \
        die "frontend migration failed (no app/frontend started)${DB_BACKUP:+; the databases from before it are saved in $DB_BACKUP}"
      heartbeat_stop
    fi
    set_up_preview_login
    # TASK-3970: older frontend images have no /app/storage, so the
    # uploads volume mounts as root's under them (an update rolled back here,
    # or older pins). The dev frontend image has its own user and volume.
    if [[ "$DEV_FRONTEND" != "1" ]]; then
      compose run --rm --no-deps -T --user 0 --entrypoint chown frontend hono:nodejs /app/storage || \
        die "could not prepare the uploads volume (no app/frontend started)"
    fi
    # The runtime reconciliation CLI lives in the app. A fresh app must first
    # see an empty advertised pool, never houses that are not healthy yet.
    mkdir -p "$HOUSES_DIR"
    if [[ ! -e "$HOUSES_POOL_FILE" ]]; then
      (set -o noclobber; printf '{"houses":[]}\n' > "$HOUSES_POOL_FILE") || \
        die "could not initialize the advertised house pool"
      chmod 0644 "$HOUSES_POOL_FILE"
    fi
    services="$(compose config --services)" || die "could not list core services"
    core_services=()
    while IFS= read -r service; do
      [[ -z "$service" || "$service" =~ ^house-h[1-9][0-9]*$ ]] || core_services+=("$service")
    done <<< "$services"
    (( ${#core_services[@]} > 0 )) || die "no core services in merged config"
    step "Starting BawtHub (this can take a few minutes)"
    log "starting named core services and waiting for health…"
    log "details: run 'bh status', or 'docker compose -p $TENANT_NAME logs -f' for live service logs"
    drop_stale_release_mounts "$TENANT_NAME" "$COMPOSE_DIR" || die "could not refresh the containers that use this release's files"
    heartbeat_start "Starting services" unhealthy_services
    if ! compose_up_wait "${core_services[@]}"; then
      # Before the certificate check: a failed core stops the wait early, often
      # before the certificate arrives, and HTTPS would take the blame.
      if report_core_failure; then die "core services did not become healthy"; fi
      if [[ "$HTTPS" == "1" ]] && ! compose exec -T https-acme grep -qxF "# domain: $HTTPS_DOMAIN" /edge/dynamic/edge.yml >/dev/null 2>&1; then
        die "no HTTPS certificate for $HTTPS_DOMAIN yet; see: docker logs $TENANT_NAME-https-acme (BawtHub itself is at http://localhost:${FRONTEND_PORT:-3000} on this machine)"
      fi
      heartbeat_stop
      explain_unhealthy "${core_services[@]}"
      die "core services did not become healthy"
    fi
    heartbeat_stop
    reconcile_houses --apply || die "house reconciliation failed; inspect its plan and journal"
    if [[ "$VOICE" == "pocket" ]]; then
      step "Setting up voices"
      log "waiting for the published preset and seeding the tenant voice catalog…"
      seeded=0
      heartbeat_start "Waiting for the voice service"
      for _ in $(seq 1 120); do
        # TASK-2916: Pocket ready in cloning mode has no published preset, so
        # there is nothing to seed and the preset default voice does not exist.
        if compose exec -T voice-backend /app/.venv/bin/python -c "$POCKET_CLONING_CHECK" >/dev/null 2>&1; then
          seeded=cloning; break
        fi
        # The seeder's own outcome decides: 0 registered the preset, 10 found
        # cloning mode (it may become ready between the two health reads).
        seed_rc=0
        compose exec -T voice-backend /app/.venv/bin/python -m bawthub.tts.seed_pocket_preset >/dev/null 2>&1 || seed_rc=$?
        if [[ "$seed_rc" == 0 ]]; then seeded=1; break; fi
        if [[ "$seed_rc" == 10 ]]; then seeded=cloning; break; fi
        sleep 5
      done
      heartbeat_stop
      [[ "$seeded" != "0" ]] || die "Pocket preset/model/catalog seeding failed; inspect voice-backend and pocket-tts logs"
    fi
    if [[ "$VOICE" == "pocket" && "$seeded" == "cloning" ]]; then
      log "voices: Pocket runs in cloning mode; no published preset to register, and the default voice is left to the owner"
    elif [[ "$VOICE" == "pocket" ]]; then
      # TASK-2658/TASK-3569: bots with no voice of their own speak BawtHub
      # Female (seeded above from Pocket's bundled state). Without
      # a default voice, chat shows "No voice" and replies are never spoken.
      # Only fills an unset default, in one conditional write, so a voice
      # chosen at any point (even while this runs) is kept. The app's settings
      # cache expires within seconds; no restart is needed.
      # TASK-3570: with Moshi on the GPU (GPU=1, still 1 after a successful
      # first start) the default is Moshi's BawtHub Female mix (catalog ID
      # bawthub-female, seeded by the voice backend), so replies are spoken
      # by Moshi like on a GPU host; its Pocket clone stands in while Moshi
      # sleeps. Otherwise Pocket's BawtHub Female.
      default_voice=pocket:bawthub-female
      [[ "$GPU" != "1" ]] || default_voice=bawthub-female
      if out="$(compose exec -T -e BAWTHUB_DEFAULT_VOICE="$default_voice" app python - <<'PY' 2>&1
import os
from llm_bawt.runtime_settings import RuntimeSettingsStore
from llm_bawt.utils.config import Config
wanted = os.environ["BAWTHUB_DEFAULT_VOICE"]
held = RuntimeSettingsStore(Config()).set_value_if_unset("global", "*", "default_voice", wanted)
print(f"default voice is BawtHub Female ({held})" if held == wanted else "default voice already set; kept")
PY
)"; then log "voices: $out"
      else log "WARNING default voice not set (bots without a voice stay silent until one is chosen): $out"; fi
    fi
    if [[ "$TENANT_OPS" == "1" ]]; then
      # Point the seeded (disabled) restart actions at this project's own
      # containers and enable them behind approval cards. Idempotent: rows
      # already classified or edited by an operator are left alone. The app
      # seeds the catalog at startup, so retry until it is there.
      log "classifying the ops catalog for this install…"
      svc_map="$(compose ps --format '{{.Service}} {{.Name}}' | \
        awk 'BEGIN{printf "{"} {printf "%s\"%s\":\"%s\"", (NR>1?",":""), $1, $2} END{print "}"}')"
      classified=0
      heartbeat_start "Waiting for the app to finish starting"
      for _ in $(seq 1 30); do
        if out="$(printf '%s' "$svc_map" | compose exec -T app python -m llm_bawt.ops.tenant_catalog --project "$TENANT_NAME" 2>&1)"; then
          classified=1; break
        fi
        sleep 5
      done
      heartbeat_stop
      if [[ "$classified" == "1" ]]; then log "ops catalog: $out"
      else log "WARNING ops catalog not classified (restart actions stay disabled): $out"; fi
    fi
    [[ "$MODE" == "dev" ]] || provision_host_access || log "host access: WARNING setup did not finish; rerun this installer"
    [[ "$MODE" == "dev" ]] || local_model_relays || log "local models: WARNING the relay to Ollama and llama.cpp on this computer was not set up; rerun this installer"
    # The long-lived voice backend caches DB snapshots for up to 60s and the
    # seeder runs in a separate process, so verify retries the voice probe
    # within its readiness deadline instead of failing on the first attempt.
    step "Checking everything works"
    heartbeat_start "Waiting for BawtHub to answer"
    "$0" verify
    heartbeat_stop
    # Up and healthy: no longer a first install to resume. The installer clears
    # its own mark, after the steps it runs once this returns.
    prune_database_backups
    rm -f -- "$(dirname "$MANIFEST")/.update/databases/$TENANT_NAME/first-copy"
    [[ "${BAWTHUB_FIRST_INSTALL:-0}" == 1 ]] || rm -f -- "$HERE/.first-install-pending"
    announce_setup
    ;;
  dev-reload)
    [[ "$MODE" == "dev" ]] || die "dev-reload requires MODE=dev"
    [[ $# -le 1 ]] || die "dev-reload takes no options (set DEV_DEPS_CHANGED=1 when uv.lock changed, DEV_FRONTEND_CHANGED=1 when frontend dependencies, schema or migrations changed)"
    [[ "${DEV_FRONTEND_CHANGED:-0}" == "0" || "${DEV_FRONTEND_CHANGED:-0}" == "1" ]] || \
      die "DEV_FRONTEND_CHANGED must be 0 or 1"
    [[ "${DEV_RELOAD_PYTHON:-1}" == "0" || "${DEV_RELOAD_PYTHON:-1}" == "1" ]] || \
      die "DEV_RELOAD_PYTHON must be 0 or 1"
    if [[ "$DEV_FRONTEND" == "1" ]]; then
      # Code edits reach the browser through HMR and Hono's tsx watch with no
      # restart. Dependency, Prisma schema/migration or Dockerfile changes:
      # rebuild, sync node_modules and migrate before the dev server restarts.
      if [[ "${DEV_FRONTEND_CHANGED:-0}" == "1" ]] || ! compose ps --status running --services 2>/dev/null | grep -qx frontend; then
        dev_frontend_sync /app/node_modules/.bin/prisma migrate deploy || \
          die "dev frontend dependency sync or migration failed; frontend left stopped"
        set_up_preview_login
      fi
      compose up -d --no-deps --wait frontend || die "dev frontend did not become healthy"
    fi
    if [[ "${DEV_DEPS_CHANGED:-0}" == "1" ]]; then
      compose run --rm --no-deps -T --entrypoint uv app \
        sync --locked --no-dev --extra mcp --extra service --extra search || \
        die "dev app dependency sync failed; app not restarted"
    elif [[ "${DEV_DEPS_CHANGED:-0}" != "0" ]]; then
      die "DEV_DEPS_CHANGED must be 0 or 1"
    fi
    # Apply overlay/image changes (notably the bridge's image-owned venv)
    # before restarting the source-mounted processes. An unchanged config is
    # a no-op here; the restart still picks up a code-only worktree push.
    # DEV_RELOAD_PYTHON=0 (a frontend-only push) skips the restart; changed
    # config, such as newly enabling the dev frontend, still recreates them.
    compose up -d --no-deps app agent-bridge workspace
    [[ "${DEV_RELOAD_PYTHON:-1}" == "0" ]] || compose restart app agent-bridge workspace
    "$0" verify
    ;;
  verify)
    log "waiting for app and frontend readiness…"
    app_port="${SERVICE_PORT:-8642}"
    fe_port="${FRONTEND_PORT:-3000}"
    timeout="${VERIFY_TIMEOUT_SECONDS:-180}"
    [[ "$timeout" =~ ^[0-9]{1,4}$ ]] && (( 10#$timeout >= 1 && 10#$timeout <= 3600 )) || \
      die "VERIFY_TIMEOUT_SECONDS must be 1–3600 seconds"
    # The public API inside the frontend container: the image serves it on
    # 3000, the HMR dev frontend's Hono on 3001 (Vite owns the published port).
    fe_api_port=3000
    (( DEV_FRONTEND )) && fe_api_port=3001
    voice_probe() {
      case "$VOICE" in
        pocket)
          # Exercise the SAME browser route and provider adapter used for chat
          # playback; /health alone can be 200 while speech is broken.
          # It proves the service token as a named job: with the picker policy
          # an unnamed caller gets 401 on everything past /providers.
          compose exec -T -e "VERIFY_STT=$([[ "$GPU" == "1" || -n "${CPU_STT_IMAGE_REF:-}" ]] && echo 1)" -e "FE_API=http://localhost:$fe_api_port" frontend node -e '
            const root = process.env.FE_API + "/api/v1/tts";
            const token = (await import("node:fs")).readFileSync(process.env.BAWTHUB_SERVICE_TOKEN_FILE, "utf8").trim();
            const headers = {"Authorization": "Bearer " + token, "X-Agent-Cron": "bootstrap-verify"};
            if (process.env.VERIFY_STT === "1") {
              const health = await (await fetch(process.env.FE_API + "/api/v1/health", {headers, signal:AbortSignal.timeout(12000)})).json();
              if (!health.stt_up || !health.realtime_ready) throw Error("Microphone input not ready");
            }
            const status = await (await fetch(root + "/providers", {headers, signal: AbortSignal.timeout(12000)})).json();
            const pocket = status.providers.find(p => p.name === "pocket");
            if (status.default_provider !== "pocket" || !pocket?.healthy || !pocket.configured || pocket.voice_count < 1) throw Error("Pocket provider not ready");
            const voices = await (await fetch(root + "/voices?provider=pocket", {headers, signal: AbortSignal.timeout(12000)})).json();
            if (!voices.voices.some(v => v.id === "pocket:alba")) throw Error("Published preset not selectable");
            const audio = await fetch(root + "/preview", {method:"POST", headers:{...headers, "Content-Type":"application/json"}, body:JSON.stringify({voice:"pocket:alba",text:"Hello."}), signal:AbortSignal.timeout(120000)});
            if (!audio.ok || !audio.headers.get("content-type")?.includes("audio/wav") || (await audio.arrayBuffer()).byteLength <= 44) throw Error("Preset speech did not produce a WAV");
          ' >/dev/null 2>&1
          ;;
        live|external)
          compose exec -T -e "FE_API=http://localhost:$fe_api_port" frontend node -e '
            const token = (await import("node:fs")).readFileSync(process.env.BAWTHUB_SERVICE_TOKEN_FILE, "utf8").trim();
            const headers = {"Authorization": "Bearer " + token, "X-Agent-Cron": "bootstrap-verify"};
            const r = await fetch(process.env.FE_API + "/api/v1/health", {headers, signal:AbortSignal.timeout(12000)});
            if (!r.ok) throw Error("Voice backend not healthy");
          ' >/dev/null 2>&1
          ;;
        *) return 0 ;;
      esac
    }
    # The first agent needs a live bridge command consumer, not just a running
    # container: the app's setup route pings it and reports ready/detail.
    agent_detail="no answer from /v1/setup/agent-runtime"
    # Authenticated as BawtHub's service bearer (llm-bawt TASK-2380 refuses
    # anonymous /v1/* once enforced). The token is read from the frontend
    # that holds it and handed to curl on stdin, never in argv.
    app_call() { # PATH [CURL ARGS...]
      local token path="$1"; shift
      token="$(compose exec -T frontend sh -c 'cat "$BAWTHUB_SERVICE_TOKEN_FILE"' 2>/dev/null | tr -d '[:space:]')"
      printf 'Authorization: Bearer %s\n' "$token" | \
        curl -fsS --max-time 10 -H @- "$@" "http://localhost:${app_port}$path" 2>/dev/null
    }
    # What the installer's hardware check read (install.sh), handed over once.
    # Optional: a refusal is tried again on the next start and never fails one.
    send_install_facts() {
      [[ -f "$HERE/.install-facts.json" ]] || return 0
      ! app_call /v1/setup/seed -H 'Content-Type: application/json' \
        --data-binary @"$HERE/.install-facts.json" >/dev/null || rm -f -- "$HERE/.install-facts.json"
    }
    agent_probe() {
      local body
      body="$(app_call /v1/setup/agent-runtime)" || return 1
      [[ "$body" =~ \"ready\"[[:space:]]*:[[:space:]]*true ]] && return 0
      [[ "$body" =~ \"detail\"[[:space:]]*:[[:space:]]*\"([^\"]*)\" ]] && agent_detail="${BASH_REMATCH[1]}"
      return 1
    }
    # Uploads: write, read back and delete one file through the frontend's own
    # storage code, as the user it runs as. Nothing stays behind. Only the
    # local volume is checked; an object store is the owner's own service.
    storage_detail="no answer from the frontend container"
    storage_probe() {
      local out
      out="$(compose exec -T frontend node_modules/.bin/tsx -e '
        import("./server/lib/storage.ts").then(async ({ getStorage }) => {
          if ((process.env.STORAGE_BACKEND || "fs").trim().toLowerCase() !== "fs") process.exit(0);
          const store = await getStorage();
          const key = `verify/upload-probe-${process.pid}-${Date.now()}`;
          const body = Buffer.from("bawthub verify");
          await store.put(key, body, "text/plain");
          const same = (await store.get(key)).body.equals(body);
          await store.delete(key);
          if (!same) throw new Error("a stored file read back differently");
          process.exit(0);
        }).catch((err) => { console.error(err.message); process.exit(1); });
      ' 2>&1)" && return 0
      [[ -z "$out" ]] || storage_detail="$(tail -n 1 <<<"$out" | cut -c1-200)"
      return 1
    }
    # Signin tenants: the modes the running app actually applies. A settings
    # row (e.g. left by an earlier trusted-lan run) beats the env default, so
    # read them from the app. Weaker than enforce fails unless the manifest
    # chose that variable's opt-out, which only warns.
    modes_detail="the app did not report its auth modes"
    modes_probe() {
      local out var effective weak=()
      out="$(compose exec -T app python -c '
from llm_bawt.api_auth import mcp, wiring
from llm_bawt.service.request_guard import GuardPolicy
mcp.ensure_store()
print("LLM_BAWT_API_AUTH_MODE", wiring.RESOLVER.mode())
print("LLM_BAWT_MCP_AUTH_MODE", mcp.RESOLVER.mode())
print("LLM_BAWT_HOST_GUARD", GuardPolicy.from_env().mode)
' 2>&1)" || return 1
      for var in "${ENFORCE_VARS[@]}"; do
        effective="$(sed -n -E "s/^$var ([a-z]+)$/\1/p" <<<"$out")"
        [[ -n "$effective" ]] || return 1
        # unresolved = this probe's process couldn't read the settings yet (a
        # cold first boot): not a verdict, so retry, and on timeout show why.
        if [[ "$effective" == "unresolved" ]]; then
          local why
          why="$(grep -v -E '^LLM_BAWT_' <<<"$out" | tail -n 1 | cut -c1-200)"
          modes_detail="$var unresolved: the app could not read its runtime settings${why:+ ($why)}"
          return 1
        fi
        [[ "$effective" != "enforce" ]] || continue
        if [[ "${!var}" != "enforce" ]]; then
          log "WARNING $var: effective mode $effective (manifest opt-out)"
        else
          weak+=("$var=$effective")
        fi
      done
      (( ${#weak[@]} == 0 )) && return 0
      modes_detail="weaker than enforce without an opt-out: ${weak[*]} (a stored settings row overrides the default; set it to enforce in the app, or set the variable in $MANIFEST to opt out)"
      modes_final=1
      return 1
    }
    # Exposure probe: every port Compose publishes beyond loopback must refuse
    # an anonymous caller with that service's own authentication refusal, for
    # every Host a client could send. Any other answer (200, redirect, 404, a
    # WebSocket 101, no answer) fails, and so does a published port this table
    # doesn't know, unless PROBE_ALLOW_PORTS lists it. Under a manifest
    # opt-out the matching finding only warns.
    exposure_failures=0 exposure_silent=0 probe_deadline=""
    probe_lan="" probe_loopback=""  # set per port by exposure_probe
    probe_body="$HOUSES_SCRATCH/exposure-probe-body"  # removed with the scratch dir on exit
    probe_finding() { # $1=opted-out(0|1) $2=message
      if [[ "$1" == "1" ]]; then
        log "WARNING exposure: $2 (manifest opt-out)"
      else
        log "exposure : FAIL ($2)"
        exposure_failures=$((exposure_failures + 1))
      fi
    }
    # $1=opt-out $2=label $3=expected status regex $4=body marker (ERE, may be
    # empty) $5=URL, then extra curl arguments. No reply is asked again for
    # up to a minute, shared by all ports from the first silent one: a service
    # that just started on a slow computer can miss 5 seconds (TASK-4228). Any
    # reply counts at once.
    probe_refusal() {
      local optout="$1" label="$2" want="$3" marker="$4" url="$5" code rc where
      shift 5
      while :; do
        rc=0 where=""
        code="$(curl -s --max-time 5 -o "$probe_body" -w '%{http_code}' "$@" "$url" 2>/dev/null)" || rc=$?
        # Refused or reset before any reply (7, 35, 56), never a timeout: repeat
        # this same request on loopback where exposure_probe allows it.
        if [[ -n "$probe_loopback" && "$code" == "000" && "$rc" =~ ^(7|35|56)$ ]]; then
          where=" on 127.0.0.1"
          code="$(curl -s --max-time 5 -o "$probe_body" -w '%{http_code}' "$@" "${url/"$probe_lan"/"$probe_loopback"}" 2>/dev/null)" || true
        fi
        [[ "$code" =~ ^($want)$ ]] && { [[ -z "$marker" ]] || grep -Eq "$marker" "$probe_body"; } && return 0
        [[ "${code:-000}" == "000" ]] || break
        : "${probe_deadline:=$(($(ticks) + (10#$timeout < 60 ? 10#$timeout : 60)))}"
        (( $(ticks) < probe_deadline )) || break
        sleep 1
      done
      if [[ "${code:-000}" == "000" ]]; then
        [[ "$optout" == "1" ]] || exposure_silent=$((exposure_silent + 1))
        probe_finding "$optout" "$label$where did not answer, so its sign-in check could not run"
      else
        probe_finding "$optout" "$label$where answered $code without credentials"
      fi
    }
    ws_headers=(-H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13'
      -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==')
    fe_upgrade_refusal=401
    [[ "$VOICE" != "off" ]] || fe_upgrade_refusal='401|000'
    # With previews off no house serves its preview port; no answer is safe.
    house_preview_mode
    preview_refusal=401
    [[ "$REPLY" == "on" ]] || preview_refusal='401|000'
    mcp_init='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"bootstrap-probe","version":"1"}}}'
    # This computer's LAN address, never failing under set -e: Linux has
    # `hostname -I`; macOS has neither that option nor a failure-safe default,
    # so it asks the default route's interface. Loopback when neither answers.
    lan_address() {
      local a="" ifc=""
      a="$(hostname -I 2>/dev/null | awk '{print $1}')" || a=""
      if [[ -z "$a" ]] && command -v ipconfig >/dev/null 2>&1; then
        ifc="$(route -n get default 2>/dev/null | awk '/interface:/ {print $2}')" || ifc=""
        a="$(ipconfig getifaddr "${ifc:-en0}" 2>/dev/null)" || a=""
      fi
      printf '%s' "${a:-127.0.0.1}"
    }
    exposure_probe() {
      local rows svc pubs pub bind port target addr base host hosts seen=" " allowed optout
      local -a tls=()
      rows="$(compose ps --format '{{.Service}}{{range .Publishers}} {{.URL}}|{{.PublishedPort}}|{{.TargetPort}}{{end}}' 2>/dev/null)" || {
        probe_finding 0 "could not list published ports"; return; }
      addr="${PROBE_ADDRESS:-}"
      [[ -n "$addr" ]] || addr="$(lan_address)"
      [[ "$addr" != *:* ]] || addr="[$addr]"
      allowed="${PROBE_ALLOW_PORTS:-}"
      allowed=" ${allowed//,/ } "
      while read -r svc pubs; do
        [[ -n "$svc" ]] || continue
        for pub in $pubs; do
          IFS='|' read -r bind port target <<<"$pub"
          [[ "$port" =~ ^[0-9]+$ ]] && (( port > 0 )) || continue
          case "$bind" in 127.*|::1|localhost) continue ;; esac
          [[ "$seen" != *" $port "* ]] || continue
          seen+="$port "
          if [[ "$allowed" == *" $port "* ]]; then
            log "WARNING exposure: port $port ($svc) published beyond loopback and not probed (PROBE_ALLOW_PORTS)"
            continue
          fi
          base="http://$addr:$port"
          # The built-in HTTPS proxy forwards every host to the frontend: same
          # refusals over TLS (-k: the probe addresses are not the cert name).
          if [[ "$svc" == https-edge ]]; then base="https://$addr:$port"; tls=(-k); else tls=(); fi
          # WSL can reset a computer's connections to its own LAN address while
          # other computers get through. A port published on every IPv4 address
          # is the same listener on 127.0.0.1, so a reset check may repeat there.
          probe_lan="$base" probe_loopback=""
          if [[ "$bind" == "0.0.0.0" && "$addr" != \[* ]] && uname -r | grep -qi microsoft; then
            probe_loopback="${base%%:*}://127.0.0.1:$port"
          fi
          hosts=("$addr:$port" "localhost:$port" "$svc")
          [[ -z "${BAWTHUB_AUTH_URL:-}" ]] || \
            hosts+=("$(sed -E 's#^https?://(\[[^]]*\]|[^:/]*).*$#\1#' <<<"$BAWTHUB_AUTH_URL")")
          case "$svc:$target" in
            frontend:3000|frontend:5173|https-edge:443) [[ "$ACCESS" == "signin" ]] ;;  # 5173: dev HMR frontend
            app:8642) [[ "$ACCESS" == "signin" && "${LLM_BAWT_API_AUTH_MODE:-}" == "enforce" ]] ;;
            app:8001) [[ "$ACCESS" == "signin" && "${LLM_BAWT_MCP_AUTH_MODE:-}" == "enforce" ]] ;;
            house-h*:5173) [[ "$BAWT_HOUSE_PREVIEW_GATE" == "on" ]] ;;  # the preview gate's port only
            *)
              probe_finding 0 "port $port ($svc) is published beyond loopback but has no known authentication; unpublish it or list it in PROBE_ALLOW_PORTS"
              continue
              ;;
          esac && optout=0 || optout=1
          # An opted-out service is expected to answer; one Host is enough to say so.
          (( optout )) && hosts=("${hosts[0]}")
          for host in "${hosts[@]}"; do
            case "$svc" in
              frontend|https-edge)
                probe_refusal "$optout" "$svc :$port /api/bots (Host $host)" 401 '"user_required"' \
                  "$base/api/bots" -H "Host: $host" ${tls[@]+"${tls[@]}"}
                probe_refusal "$optout" "$svc :$port /api/bots with forged identity headers (Host $host)" \
                  401 '"user_required"' "$base/api/bots" -H "Host: $host" ${tls[@]+"${tls[@]}"} \
                  -H 'Remote-User: admin' -H 'X-Forwarded-User: admin' -H 'X-BawtHub-Subject: admin'
                # With no voice backend the frontend has no upgrade route and
                # closes the socket without a reply; with one it must be 401.
                probe_refusal "$optout" "$svc :$port WebSocket upgrade (Host $host)" "$fe_upgrade_refusal" '' \
                  "$base/api/v1/ws" -H "Host: $host" ${tls[@]+"${tls[@]}"} "${ws_headers[@]}"
                ;;
              app)
                if [[ "$target" == "8642" ]]; then
                  probe_refusal "$optout" "app API :$port /v1/bots (Host $host)" '401|421' \
                    '"(missing_credentials|host_not_allowed)"' "$base/v1/bots" -H "Host: $host"
                  probe_refusal "$optout" "app API :$port WebSocket upgrade (Host $host)" '4[0-9][0-9]' '' \
                    "$base/v1/bots" -H "Host: $host" "${ws_headers[@]}"
                else
                  probe_refusal "$optout" "MCP :$port initialize (Host $host)" '401|421' \
                    '"(missing_credentials|service_key_required|host_not_allowed)"' "$base/mcp" -H "Host: $host" \
                    -X POST -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
                    --data "$mcp_init"
                fi
                ;;
              *)
                probe_refusal "$optout" "house preview :$port / (Host $host)" "$preview_refusal" '' "$base/" -H "Host: $host"
                probe_refusal "$optout" "house preview :$port WebSocket upgrade (Host $host)" "$preview_refusal" '' \
                  "$base/" -H "Host: $host" "${ws_headers[@]}"
                ;;
            esac
          done
        done
      done <<<"$rows"
    }
    deadline=$(($(ticks) + 10#$timeout))
    app_ok=0; frontend_ok=0; storage_ok=0; voice_ok=0; agent_ok=0; houses_ok=0; tools_ok=0; https_ok=1
    [[ "$HTTPS" != "1" ]] || https_ok=0
    modes_ok=1; modes_final=0
    [[ "$ACCESS" != "signin" ]] || modes_ok=0
    (( HOUSES > 0 )) || houses_ok=1
    [[ "$AGENT_TOOLS" == "1" ]] || tools_ok=1
    tools_probe() { # both agent tool services pass their healthchecks
      local states
      states="$(compose ps --format '{{.Service}} {{.Health}}' 2>/dev/null)" || return 1
      grep -qx "playwright-mcp healthy" <<<"$states" && grep -qx "crawl4ai healthy" <<<"$states"
    }
    houses_probe() { # every house's bridge answers its healthcheck
      local states i
      states="$(compose ps --format '{{.Service}} {{.Health}}' 2>/dev/null)" || return 1
      for ((i = 1; i <= HOUSES; i++)); do
        grep -qx "house-h$i healthy" <<<"$states" || return 1
      done
    }
    while (( $(ticks) < deadline )); do
      if (( ! app_ok )) && curl -fsS --max-time 5 "http://localhost:${app_port}/health" >/dev/null 2>&1; then
        app_ok=1; log "app /health : OK"
      fi
      if (( ! frontend_ok )) && curl -fsS --max-time 5 "http://localhost:${fe_port}/api/health" >/dev/null 2>&1; then
        frontend_ok=1; log "frontend /api/health : OK"
      fi
      # Built-in HTTPS: the address people open answers on its published port
      # with a certificate this machine trusts for HTTPS_DOMAIN (name pinned
      # to loopback, so local DNS doesn't matter).
      if (( frontend_ok && ! https_ok )) && curl -fsS --max-time 5 \
          --resolve "$HTTPS_DOMAIN:$HTTPS_PORT:127.0.0.1" "$AGENT_ORIGIN/api/health" >/dev/null 2>&1; then
        https_ok=1; log "https $AGENT_ORIGIN/api/health (certificate verified) : OK"
      fi
      if (( frontend_ok && ! storage_ok )) && storage_probe; then
        storage_ok=1; log "uploads : OK"
      fi
      if (( frontend_ok && ! voice_ok )) && voice_probe; then
        voice_ok=1; log "voice ($VOICE) : OK"
      fi
      (( ! app_ok || ! frontend_ok )) || send_install_facts
      if (( app_ok && ! agent_ok )) && agent_probe; then
        agent_ok=1; log "agent runtime : OK"
      fi
      if (( ! houses_ok )) && houses_probe; then
        houses_ok=1; log "houses ($HOUSES) : OK"
      fi
      if (( ! tools_ok )) && tools_probe; then
        tools_ok=1; log "agent tools : OK"
      fi
      if (( app_ok && ! modes_ok && ! modes_final )) && modes_probe; then
        modes_ok=1; log "auth modes (API, MCP, host guard) : OK"
      fi
      if (( app_ok && frontend_ok && storage_ok && https_ok && voice_ok && agent_ok && houses_ok && tools_ok && modes_ok )); then
        exposure_probe
        (( exposure_failures == 0 || exposure_failures > exposure_silent )) || \
          die "verify failed: $exposure_failures exposure finding(s); a published port did not answer"
        (( exposure_failures == 0 )) || \
          die "verify failed: $exposure_failures exposure finding(s); a published port answers without credentials"
        log "exposure (published ports refuse anonymous callers) : OK"
        log "verify OK"; exit 0
      fi
      # A definite weak mode won't fix itself by waiting.
      (( modes_final )) && break
      sleep 2
    done
    (( app_ok )) || log "app /health : FAIL (port $app_port)"
    (( frontend_ok )) || log "frontend /api/health : FAIL (port $fe_port)"
    (( storage_ok || ! frontend_ok )) || log "uploads : FAIL (the frontend cannot save files: $storage_detail)"
    (( https_ok )) || log "https $AGENT_ORIGIN : FAIL (no verified answer for $HTTPS_DOMAIN on port ${HTTPS_PORT:-}; see docker logs $TENANT_NAME-https-acme and $TENANT_NAME-https-edge)"
    if (( ! voice_ok )); then
      host_memory_mib
      if [[ "$VOICE" == pocket && -n "$REPLY" ]] && (( REPLY < VOICE_MIN_MIB )); then
        log "voice ($VOICE) : FAIL (not enough memory for voice: have ${REPLY} MiB, need ${VOICE_MIN_MIB})"
      else
        log "voice ($VOICE) : FAIL (pocket: model, catalog or synthesis; live and external: backend health)"
      fi
    fi
    (( agent_ok )) || log "agent runtime : FAIL ($agent_detail; inspect the agent-bridge logs)"
    (( houses_ok )) || log "houses : FAIL (not every house-h* bridge is healthy; inspect their logs)"
    (( tools_ok )) || log "agent tools : FAIL (playwright-mcp or crawl4ai not healthy; inspect their logs)"
    (( modes_ok )) || log "auth modes : FAIL ($modes_detail)"
    (( ! modes_final )) || die "verify failed: an auth mode is weaker than enforce"
    die "readiness timed out after $timeout seconds; inspect 'docker compose --project-name $TENANT_NAME logs'"
    ;;
  import-vault)
    [[ $# -le 1 ]] || die "import-vault takes no options"
    import_vault
    ;;
  *)
    die "unknown action: $ACTION (use: up|update [--pins FILE]|houses [--apply]|config|down|verify|paths|dev-reload|import-vault)"
    ;;
esac
