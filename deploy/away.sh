#!/usr/bin/env bash
# Remote access for a phone, through Tailscale in a container (TASK-4777).
#
#   away.sh start|status|stop PROJECT ORIGIN
#
# bh away runs it for an installed BawtHub. It shares one address, the one
# BawtHub's name points to, as its own device on the person's Tailscale
# network. It never touches a Tailscale that is already on this computer, needs
# no root, opens no port and never sees a password: the person signs in and
# approves the address themselves. Settings › Phone app shows how far it is, read
# from the container by its label (llm-bawt ops/away_network.py).
set -euo pipefail
export LC_ALL=C

LABEL=com.bawthub.away-network
IMAGE="${BAWTHUB_AWAY_IMAGE:-tailscale/tailscale:stable}"
PAGE='Settings › Phone app › Away from home'

die() { printf 'bh away: %s\n' "$*" >&2; exit 1; }

(( $# == 3 )) || die 'usage: away.sh start|status|stop PROJECT ORIGIN'
action="$1" project="$2" origin="$3"
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]{0,47}$ ]] || die 'the project name is not usable'
container="$project-away" volume="$project-away-state"

ours() { docker ps --all --no-trunc --quiet --filter "label=$LABEL=$project"; }
# The label, never the name alone, says a volume is this script's to use or remove.
our_volume() { docker volume ls --quiet --filter "label=$LABEL=$project"; }
in_container() { docker exec "$1" tailscale "${@:2}"; }

# The home address BawtHub's name points to. Only this computer's own, in a home
# network's ranges: never another machine, loopback, another VPN or the internet.
home_address() {
  local host="${origin#https://}" ip
  [[ "$origin" == https://* ]] || die "BawtHub has no https:// address yet. $PAGE shows how to get one."
  host="${host%%/*}"; host="${host%%:*}"
  ip="$(getent ahostsv4 "$host" | awk 'NR == 1 { print $1 }')" || true
  [[ -n "$ip" ]] || die "no address found for $host. Check that BawtHub opens at $origin on this computer."
  [[ "$ip" =~ ^(10\.[0-9]+|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\.[0-9]+\.[0-9]+$ ]] \
    || die "$host points to $ip, which is not an address on a home network, so it can't be shared."
  [[ "$(ip -4 route get "$ip" 2>/dev/null)" == local\ * ]] \
    || die "$host points to $ip, which is not this computer, so it can't be shared from here. For another way: $PAGE, Set it up myself."
  printf '%s\n' "$ip"
}

# Prints one line, never the link: whoever opens it adds this computer to their
# network, so only the page hands it out, to an admin.
report() {
  local id="$1" json state link
  json="$(in_container "$id" status --json 2>/dev/null)" || true
  state="$(sed -n 's/^[[:space:]]*"BackendState": "\([A-Za-z]*\)".*/\1/p' <<< "$json" | head -n 1)"
  link="$(sed -n 's|^[[:space:]]*"AuthURL": "\(https://[^"]*\)".*|\1|p' <<< "$json" | head -n 1)"
  case "$state" in
    Running) printf 'Tailscale is signed in and offers %s. If the phone test fails, approve that address: %s.\n' "$2" "$PAGE" ;;
    NeedsLogin)
      [[ -n "$link" ]] || return 1
      printf 'Tailscale is running and waiting for the person to sign in. The sign-in button is in %s.\n' "$PAGE" ;;
    *) return 1 ;;
  esac
}

route_of() { docker container inspect --format "{{index .Config.Labels \"$LABEL.route\"}}" "$1"; }

case "$action" in
  start)
    [[ "$(uname -s)" == Linux ]] && ! grep -qiE 'microsoft|linuxkit' /proc/sys/kernel/osrelease \
      && [[ "$(docker info --format '{{.OperatingSystem}}')" != *'Docker Desktop'* ]] \
      || die "on a Mac or Windows computer, install Tailscale on the computer itself. $PAGE has the steps."
    # A Tailscale already here may share other addresses; leave all of it alone.
    if command -v tailscale >/dev/null && tailscale status >/dev/null 2>&1; then
      die "Tailscale already runs on this computer. Nothing was changed. Use that one: $PAGE, Set it up myself."
    fi
    route="$(home_address)/32"
    id="$(ours)"
    if [[ -n "$id" && "$(route_of "$id")" == "$route" ]]; then
      docker start "$id" >/dev/null
    else
      docker pull --quiet "$IMAGE" >/dev/null || die 'could not download Tailscale. Check the internet connection and try again.'
      docker volume create --label "$LABEL=$project" "$volume" >/dev/null || die 'could not make a place for the sign-in.'
      [[ "$(our_volume)" == "$volume" ]] || die "a Docker volume named $volume is already here and isn't BawtHub's. Nothing was changed."
      # Only the container is replaced: the sign-in is in the volume. A new address needs its own approval.
      [[ -z "$id" ]] || docker rm --force "$id" >/dev/null
      # tailscale up asks again after a restart, so a link is never lost. No Docker
      # log: Tailscale writes the sign-in link to it.
      id="$(docker run --detach --init --name "$container" --restart unless-stopped --log-driver none \
        --label "$LABEL=$project" --label "$LABEL.route=$route" --volume "$volume:/var/lib/tailscale" \
        --entrypoint sh "$IMAGE" -c \
        '(until tailscale up --hostname=bawthub --accept-dns=false --advertise-routes="$1"; do sleep 2; done) &
         exec tailscaled --tun=userspace-networking --statedir=/var/lib/tailscale' sh "$route")" \
        || die 'could not start Tailscale.'
    fi
    for (( i = 0; i < 60; i++ )); do
      if report "$id" "$route"; then exit 0; fi
      sleep 1
    done
    die "Tailscale started but gave no sign-in link within a minute. Check the internet connection, then run bh away start again." ;;
  status)
    id="$(ours)"
    [[ -n "$id" ]] || { printf 'Not set up. Run bh away start.\n'; exit 0; }
    route="$(route_of "$id")"
    now="$(home_address)/32"
    [[ "$now" == "$route" ]] || printf 'The home address is now %s, but %s is shared. Run bh away start to share the new one.\n' "$now" "$route"
    report "$id" "$route" || printf 'Tailscale is stopped or still starting. Run bh away start.\n' ;;
  stop)
    id="$(ours)"
    if [[ -n "$id" ]]; then
      # Signing out also ends the approval; offline, the person removes the device in Tailscale.
      in_container "$id" logout >/dev/null 2>&1 || printf 'Could not sign out. If Tailscale › Machines still lists a device named bawthub, remove it.\n' >&2
      docker rm --force "$id" >/dev/null
    fi
    if [[ -n "$(our_volume)" ]]; then docker volume rm "$(our_volume)" >/dev/null; fi
    printf 'Remote access is off. BawtHub works at home as before.\n' ;;
  *) die 'usage: bh away start|status|stop' ;;
esac
