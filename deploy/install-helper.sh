#!/bin/bash
# install-helper.sh - let this Mac or Linux computer run code tests for a BawtHub
# on another computer (TASK-4948). Windows: install-helper.ps1.
#
#   curl -fsSL https://github.com/bawthub/bawthub/releases/latest/download/install-helper.sh | bash
#
# The BawtHub installer opens it as "Help another computer". It needs Docker and
# nothing else: no BawtHub install, no open port, no login for bots. It
#   1. builds one small container from deploy/helper,
#   2. when this desktop can tell, writes how long nobody has used it, for "Only when idle",
#   3. shows a code to enter in BawtHub, then keeps the container running.
# Run it again to pair again or to stop helping (--remove).
# BAWTHUB_ADDRESS answers the address question.
# The release workflow stamps the two values below; an unstamped copy uses the
# latest bawthub/bawthub release.
RELEASE_REPO=''
RELEASE_TAG=''
set -euo pipefail

NAME=bawthub-helper
LABEL=com.bawthub.helper-idle
FOLDER="$HOME/.bawthub-helper"
STATE="$FOLDER/state"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UNIT="$HOME/.config/systemd/user/$NAME-idle.service"
OS="$(uname -s)"

say() { printf 'BawtHub: %s\n' "$*"; }
fail() { printf '\nCould not finish: %s\n' "$1" >&2; exit 1; }
ask() {
  printf '%s' "$1" > /dev/tty
  IFS= read -r REPLY < /dev/tty || fail 'no answer received.'
}

check_docker() {
  command -v docker > /dev/null || fail 'Docker is not installed. Install it from https://docs.docker.com/get-started/get-docker/, start it, then run this again.'
  local problem
  problem="$(docker info 2>&1 > /dev/null)" && return 0
  case "$problem" in
    *'permission denied'*) fail "your user cannot use Docker. Run: sudo usermod -aG docker \$USER
  then log out and back in, and run this again." ;;
    *) fail 'Docker is not running. Start it, wait until it is ready, then run this again.' ;;
  esac
}

# The socket as Docker itself sees it. Docker Desktop and the Mac ones keep theirs
# in a virtual machine, at the usual path.
docker_socket() {
  local host=''
  if [ "$OS" = Linux ] && [ "$(docker info --format '{{.OperatingSystem}}')" != 'Docker Desktop' ]; then
    host="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2> /dev/null || true)}"
  fi
  case "$host" in unix://*) printf '%s' "${host#unix://}" ;; *) printf /var/run/docker.sock ;; esac
}

computer_name() {
  if [ "$OS" = Darwin ]; then scutil --get ComputerName 2> /dev/null || hostname -s
  else hostname -s 2> /dev/null || uname -n; fi
}
computer_system() {
  if [ "$OS" = Darwin ]; then printf 'macOS %s' "$(sw_vers -productVersion)"
  else (. /etc/os-release && printf '%s' "${PRETTY_NAME:-Linux}") 2> /dev/null || printf Linux; fi
}

# ── Idle time ───────────────────────────────────────────────────────────────
# A container can't see the keyboard or mouse, so a tiny script on the desktop
# writes the seconds since someone last used them. Nothing else is recorded.
write_idle_script() {
  cat > "$FOLDER/idle.sh" << 'EOF'
#!/bin/bash
# Writes how many seconds ago someone last used this computer, for BawtHub's
# "Only when idle". Made by install-helper.sh.
idle_seconds() {
  local ms=''
  if [ "$(uname -s)" = Darwin ]; then
    ioreg -r -d 1 -k HIDIdleTime | awk '/"HIDIdleTime"/ { printf "%d\n", $NF / 1000000000; exit }'
    return
  fi
  ms="$(gdbus call --session --dest org.gnome.Mutter.IdleMonitor --object-path /org/gnome/Mutter/IdleMonitor/Core \
    --method org.gnome.Mutter.IdleMonitor.GetIdletime 2> /dev/null | sed -n 's/^(uint64 \([0-9]*\),)$/\1/p')"
  # Under Wayland xprintidle only sees the older X programs.
  [ -n "$ms" ] || [ "${XDG_SESSION_TYPE:-}" = wayland ] || ms="$(xprintidle 2> /dev/null)"
  [ -z "$ms" ] || echo $((ms / 1000))
}
state="$(dirname "$0")/state"
while :; do
  seconds="$(idle_seconds)"
  if [ -n "$seconds" ]; then
    echo "$seconds" > "$state/idle.new" && mv -f "$state/idle.new" "$state/idle"
  fi
  [ "${1:-}" != once ] || { [ -n "$seconds" ]; exit; }
  sleep 20
done
EOF
}

start_idle() {
  write_idle_script
  bash "$FOLDER/idle.sh" once || return 1
  if [ "$OS" = Darwin ]; then
    mkdir -p "$(dirname "$PLIST")"
    cat > "$PLIST" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$FOLDER/idle.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
EOF
    launchctl bootout "gui/$UID/$LABEL" 2> /dev/null && sleep 1
    launchctl bootstrap "gui/$UID" "$PLIST" 2> /dev/null
  else
    mkdir -p "$(dirname "$UNIT")"
    cat > "$UNIT" << EOF
[Unit]
Description=Tells BawtHub how long nobody has used this computer

[Service]
ExecStart=/bin/bash "$FOLDER/idle.sh"
Restart=always
RestartSec=20

[Install]
WantedBy=default.target
EOF
    systemctl --user daemon-reload 2> /dev/null && systemctl --user enable "$NAME-idle" 2> /dev/null \
      && systemctl --user restart "$NAME-idle"
  fi
}

stop_idle() {
  if [ "$OS" = Darwin ]; then
    launchctl bootout "gui/$UID/$LABEL" 2> /dev/null || true
  else
    systemctl --user disable --now "$NAME-idle" 2> /dev/null || true
  fi
  rm -f "$PLIST" "$UNIT" "$FOLDER/idle.sh" "$STATE/idle"
}

# ── Stop helping ────────────────────────────────────────────────────────────
# Docker restarts the helper by itself, so nothing counts as stopped until Docker
# says the container is gone.
remove_container() {
  local left
  docker rm -f "$NAME" > /dev/null 2>&1 || true
  left="$(docker ps -aq --filter "name=^/$NAME\$" 2> /dev/null)" && [ -z "$left" ]
}
remove() {
  remove_container || fail 'Docker did not remove the helper, so this computer may still be helping. Check that Docker is running, then run this again and choose Stop helping.'
  stop_idle
  # On Linux the container wrote the key as root.
  if [ -e "$STATE/key" ]; then
    rm -f "$STATE/key" 2> /dev/null || docker run --rm --security-opt label=disable -v "$STATE:/state" --entrypoint rm "$NAME" -f /state/key /state/key.new \
      || fail "the helper stopped, but its key is still in $STATE. Run this again and choose Stop helping."
  fi
  docker rmi "$NAME" > /dev/null 2>&1 || true
  rm -rf "$FOLDER"
  say 'this computer no longer helps. In BawtHub, open Settings > Helper PCs and choose Remove PC to take it off the list.'
}

# A failed or cancelled first pairing leaves nothing running.
PAIRING=0
cleanup() { (( ! PAIRING )) || [ -e "$STATE/key" ] || stop_idle; }

main() {
  local address source base here=''
  case "$OS" in Darwin | Linux) ;; *) fail 'this one is for a Mac or Linux. On Windows use install-helper.ps1.' ;; esac
  (( EUID != 0 )) || [ "$OS" != Darwin ] || fail 'run this as yourself, without sudo.'
  case "${1:-}" in '' | --remove) ;; *) fail "unknown option: $1 (the only one is --remove)." ;; esac
  check_docker
  if [ "${1:-}" = --remove ]; then remove; return 0; fi

  if [ -e "$STATE/key" ] && [ -z "${BAWTHUB_ADDRESS:-}" ]; then
    printf '\n  This computer is already set up to help.\n\n  1) Pair it again with a new code\n  2) Stop helping\n  3) Quit\n\n' > /dev/tty
    ask 'Choose [3]: '
    case "$REPLY" in 1) ;; 2) remove; return 0 ;; '' | 3 | q | Q) return 0 ;; *) fail 'choose 1, 2 or 3.' ;; esac
  fi

  address="${BAWTHUB_ADDRESS:-}"
  if [ -z "$address" ]; then
    printf '\n  This computer will run code tests in Docker for your BawtHub, which runs on another computer.\n' > /dev/tty
    printf '  It gets a copy of the project code. Bots get no login here.\n\n' > /dev/tty
    ask "Your BawtHub's address, as your browser shows it: "
    address="$REPLY"
  fi
  [ -n "$address" ] || fail 'it needs the address you open BawtHub at.'

  # A source checkout has the files beside this script.
  if [ -f "${BASH_SOURCE[0]:-}" ]; then here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; fi
  if [ -n "$RELEASE_TAG" ]; then base="https://github.com/${RELEASE_REPO:-bawthub/bawthub}/releases/download/$RELEASE_TAG"
  else base="https://github.com/${RELEASE_REPO:-bawthub/bawthub}/releases/latest/download"; fi
  source="${BAWTHUB_HELPER_SOURCE:-$base/helper.tar.gz}"
  if [ -n "$here" ] && [ -f "$here/helper/helper.py" ]; then source="$here/helper"; fi
  say 'preparing the helper...'
  docker build --quiet --tag "$NAME" "$source" > /dev/null || fail 'Docker could not build the helper. Read its message above.'

  mkdir -p "$STATE"
  chmod 700 "$FOLDER"
  PAIRING=1
  trap cleanup EXIT
  trap 'exit 130' INT TERM HUP
  if ! start_idle; then
    stop_idle
    say "this desktop can't tell when someone is using it, so \"Only when idle\" won't be offered."
  fi
  local -a options=(--security-opt label=disable -e "BAWTHUB_ADDRESS=$address" -v "$STATE:/state" -v "$(docker_socket):/var/run/docker.sock")
  docker run --rm "${options[@]}" -e "HELPER_NAME=$(computer_name)" -e "HELPER_SYSTEM=$(computer_system)" "$NAME" pair || exit 1
  remove_container || fail 'Docker did not remove the old helper. Check that Docker is running, then run this again.'
  docker run -d --name "$NAME" --restart unless-stopped --log-driver local --log-opt max-size=5m "${options[@]}" "$NAME" > /dev/null \
    || fail 'Docker could not start the helper. Read its message above.'
  say 'done. This computer helps whenever Docker is running. To stop, run this again.'
}
main "$@"
