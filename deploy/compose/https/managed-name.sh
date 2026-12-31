#!/usr/bin/env bash
# Run on the Docker HOST, not inside a bridged container. stdout is the name.
#
#   managed-name.sh IDENTITY API              enroll or refresh this computer's address
#   managed-name.sh IDENTITY "" MANIFEST      timer refresh (does nothing for a stale job)
#   managed-name.sh IDENTITY API "" LABEL     also claim LABEL.<suffix> as the name; the
#                                             previous names stay as redirecting aliases
#
# IDENTITY lines: service URL, credential, current name, aliases (space-separated).
set -euo pipefail
umask 077
identity="$1"
new_api="${2:-}"
manifest="${3:-}"
label="${4:-}"
if [[ -n "$manifest" ]]; then
  # A job left behind by an interrupted configure/uninstall must not write DNS.
  [[ -f "$manifest" && -f "$identity" && ! -L "$identity" ]] || exit 0
  # Turned off (the installer's hide_managed_name).
  [[ ! -e "$identity.off" ]] || exit 0
  # An earlier name counts: a rename may not have reached the settings yet.
  grep -qx 'HTTPS_DNS_PROVIDER=dns_bawthub' "$manifest" || exit 0
  used=
  for name in $(sed -n '3,4p' "$identity"); do
    ! grep -qxF "HTTPS_DOMAIN=$name" "$manifest" || used=1
  done
  [[ -n "$used" ]] || exit 0
fi
fail() { printf 'managed HTTPS: %s\n' "$*" >&2; exit "${fail_status:-1}"; }
valid_api() { [[ "$1" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$ ]]; }
# A friendly label: 3-30 of a-z, 0-9 and single hyphens, starting with a letter.
valid_label() { [[ "$1" =~ ^[a-z][a-z0-9-]{1,28}[a-z0-9]$ && "$1" != *--* && "$1" != i-* && "$1" != xn-* ]]; }
valid_name() {
  local first="${1%%.*}"
  [[ ${#1} -le 253 && "$1" =~ ^[a-z0-9-]+(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]] &&
    { [[ "$first" =~ ^i-[a-f0-9]{32}$ ]] || valid_label "$first"; }
}
[[ -z "$label" ]] || valid_label "$label" ||
  fail 'A name is 3 to 30 lowercase letters, digits or single hyphens, starting with a letter.'

case "$(uname -s)" in
  Linux)
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk 'NR == 1 { for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit } }')" || ip= ;;
  Darwin)
    iface="$(/sbin/route -n get default 2>/dev/null | awk '$1 == "interface:" { print $2 }')" || iface=
    ip="$(/usr/sbin/ipconfig getifaddr "$iface" 2>/dev/null)" || ip= ;;
  *) fail 'Automatic LAN address selection needs Linux or macOS.' ;;
esac
if ! [[ "$ip" =~ ^(10\.[0-9]+|172\.(1[6-9]|2[0-9]|3[01])|192\.168)\.[0-9]+\.[0-9]+$ ]]; then
  fail 'No private IPv4 address on the default route. Check the Wi-Fi or Ethernet connection.'
fi
# The route to the internet decides the address; a full-tunnel VPN can make it
# the VPN's private address instead of this computer's Wi-Fi/Ethernet one.
# Said once by the installer, not every timer refresh.
[[ -n "$manifest" ]] || printf 'managed HTTPS: publishing %s as this computer'"'"'s LAN address. If a full-tunnel VPN is on, this may be the VPN'"'"'s address; turn it off and run the installer again.\n' "$ip" >&2

[[ ! -L "$identity" ]] || fail 'The local identity must not be a symbolic link.'
if [[ ! -e "$identity" ]]; then
  valid_api "$new_api" || fail 'No managed-name service is configured for this installer.'
  mkdir -p "$(dirname "$identity")"
  tmp="$(mktemp "${identity}.XXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  bearer="$(openssl rand -hex 32)" || fail 'Could not generate an install credential (openssl needed).'
  printf '%s\n%s\n' "$new_api" "$bearer" > "$tmp"
  # Another first invocation may already have won. Both use the saved bearer.
  ln "$tmp" "$identity" 2>/dev/null || [[ -f "$identity" ]] || fail 'Could not save the local identity.'
  rm -f "$tmp"
fi
[[ -f "$identity" && ! -L "$identity" && -O "$identity" ]] || fail 'The local identity must be a regular file owned by you.'
if [[ "$(uname -s)" == Darwin ]]; then mode="$(stat -f '%Lp' "$identity")"; else mode="$(stat -c '%a' "$identity")"; fi
[[ "$mode" == 600 ]] || fail 'The local identity must have mode 600.'
old_name='' old_aliases=''
{ IFS= read -r api && IFS= read -r bearer; IFS= read -r old_name || true; IFS= read -r old_aliases || true; } < "$identity"
valid_api "$api" && [[ "$bearer" =~ ^[a-f0-9]{64}$ ]] || fail 'The local identity is incomplete; restore it from backup to keep your name.'
[[ -z "$old_name" ]] || valid_name "$old_name" || fail 'The saved LAN name is invalid.'
# The service derives the install id from the credential the same way.
id="i-$(printf 'bawthub-lan-name:v1:%s' "$bearer" | openssl dgst -sha256 | awk '{ print substr($NF, 1, 32) }')"
[[ "$id" =~ ^i-[a-f0-9]{32}$ ]] || fail 'Could not derive the install id (openssl needed).'

# shellcheck source=device-id.sh
source "$(dirname "${BASH_SOURCE[0]}")/device-id.sh"
device="$(device_id)"
[[ "$device" =~ ^[a-f0-9]{64}$ ]] || device=''

# One request: prints the response headers and body, then the status code last.
call() {
  # Never place the bearer in another process's argument list or in output.
  { printf 'header = "Authorization: Bearer %s"\n' "$bearer"
    [[ -z "$device" ]] || printf 'header = "X-BawtHub-Device: %s"\n' "$device"
    # A reinstall asking for its computer's own name takes it over while registering.
    [[ -z "$label" ]] || printf 'header = "X-BawtHub-Name: %s"\n' "$label"; } | curl -q --config - --proto '=https' \
    --silent --show-error --include --write-out '\n%{http_code}' --connect-timeout 5 --max-time 45 \
    --request "$1" --header 'Content-Type: application/json' --data "$3" "$api$2"
}
header() { printf '%s\n' "$reply" | awk -v want="$1" 'tolower($1) == want { $1 = ""; sub(/^ /, ""); sub(/\r$/, ""); print; exit }'; }

[[ -n "$manifest" ]] || rm -f "$identity.off"
if [[ -n "$old_name" ]]; then
  reply="$(call PUT "/v1/installs/$id/address" "{\"ip\":\"$ip\"}")" || reply=
else
  reply="$(call POST /v1/installs "{\"ip\":\"$ip\"}")" || reply=
fi
# Turned off while this refresh was on its way: it may have published after the
# installer's removal, so remove it again. The marker is written before that
# removal, so either this sees it or the removal came last.
if [[ -n "$manifest" && -e "$identity.off" ]]; then
  reply="$(call DELETE "/v1/installs/$id/address" '')" || reply=
  # Emptied, the marker keeps this off and the installer's next run tries again.
  [[ "${reply##*$'\n'}" =~ ^(200|404)$ ]] || : > "$identity.off"
  exit 0
fi
if [[ "${reply##*$'\n'}" == 429 ]]; then
  fail_status=75  # Temporary: the installer must not ask again right away.
  # Retry-After is seconds. Say the time itself, rounded up to a minute: the
  # installer keeps this text and shows it again later. GNU date, then macOS.
  wait_s="$(header retry-after:)"; [[ "$wait_s" =~ ^[0-9]{1,7}$ ]] || wait_s=60
  retry_at=$(( $(date +%s) + 10#$wait_s + 59 ))
  retry_at="$(date -d "@$retry_at" '+%b %-d at %-I:%M %p %Z' 2>/dev/null || date -r "$retry_at" '+%b %-d at %-I:%M %p %Z')"
  if [[ -z "$old_name" ]]; then
    fail "The name service gives each network only a few new names per day, and this network has used today's. Try again after $retry_at."
  fi
  fail "The name service is limiting requests from this network. Try again after $retry_at; the saved identity is unchanged."
fi
[[ "${reply##*$'\n'}" == 200 ]] ||
  fail 'The name service did not update DNS. The saved identity is unchanged; retry with the same install.'

if [[ -n "$label" ]]; then
  reply="$(call PUT "/v1/installs/$id/name" "{\"label\":\"$label\"}")" || reply=
  case "${reply##*$'\n'}" in
    200) ;;
    409)
      case "$reply" in
        *'"name_taken"'*) fail "$label is already taken. Choose another name." ;;
        *'"name_reserved"'*) fail "$label is reserved. Choose another name." ;;
        *) fail "$label can't be used. Choose another name." ;;
      esac ;;
    429) fail 'This install has changed its name too often today; try again tomorrow.' ;;
    *) fail 'The name service did not change the name. Nothing was changed; try again.' ;;
  esac
fi

name="$(header x-bawthub-lan-name:)"
aliases="$(header x-bawthub-lan-aliases:)"
valid_name "$name" || fail 'The name service sent an invalid name.'
# Aliases share the name's domain (the service issues challenges only there).
for each in $aliases; do
  valid_name "$each" && [[ "${each#*.}" == "${name#*.}" ]] || fail 'The name service sent an invalid name.'
done
# The service may only move the name within its own domain.
[[ -z "$old_name" || "${name#*.}" == "${old_name#*.}" ]] || fail 'The name service sent a name outside its domain.'
if [[ -z "$manifest" && ( "$name" != "$old_name" || "$aliases" != "$old_aliases" ) ]]; then
  tmp="$(mktemp "${identity}.XXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  printf '%s\n%s\n%s\n%s\n' "$api" "$bearer" "$name" "$aliases" > "$tmp"
  mv -f "$tmp" "$identity"
fi
printf '%s\n' "$name"
