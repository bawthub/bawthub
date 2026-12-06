#!/usr/bin/env bash
# Run on the Docker HOST, not inside a bridged container. stdout is the name.
set -euo pipefail
umask 077
identity="$1"
new_api="${2:-}"
manifest="${3:-}"
if [[ -n "$manifest" ]]; then
  # A job left behind by an interrupted configure/uninstall must not write DNS.
  [[ -f "$manifest" && -f "$identity" && ! -L "$identity" ]] || exit 0
  name="$(sed -n '3p' "$identity")"
  [[ -n "$name" ]] && grep -qx 'HTTPS_DNS_PROVIDER=dns_bawthub' "$manifest" && \
    grep -qxF "HTTPS_DOMAIN=$name" "$manifest" || exit 0
fi
fail() { printf 'managed HTTPS: %s\n' "$*" >&2; exit 1; }
valid_api() { [[ "$1" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$ ]]; }
valid_name() { [[ ${#1} -le 253 && "$1" =~ ^i-[a-f0-9]{32}(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]]; }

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
old_name=''
{ IFS= read -r api && IFS= read -r bearer; IFS= read -r old_name || true; } < "$identity"
valid_api "$api" && [[ "$bearer" =~ ^[a-f0-9]{64}$ ]] || fail 'The local identity is incomplete; restore it from backup to keep your name.'
if [[ -n "$old_name" ]]; then
  valid_name "$old_name" || fail 'The saved LAN name is invalid.'
  method=PUT; path="/v1/installs/${old_name%%.*}/address"
else
  method=POST; path=/v1/installs
fi
# Never place the bearer in another process's argument list or in output.
reply="$(printf 'header = "Authorization: Bearer %s"\n' "$bearer" | curl -q --config - --proto '=https' \
  --silent --show-error --fail --output /dev/null --dump-header - --connect-timeout 5 --max-time 45 \
  --request "$method" --header 'Content-Type: application/json' --data "{\"ip\":\"$ip\"}" "$api$path")" ||
  fail 'The name service did not update DNS. The saved identity is unchanged; retry with the same install.'
name="$(printf '%s\n' "$reply" | awk 'tolower($1) == "x-bawthub-lan-name:" { sub(/\r$/, "", $2); print $2 }')"
valid_name "$name" && [[ -z "$old_name" || "$old_name" == "$name" ]] || fail 'The name service sent an invalid or changed name.'
if [[ -z "$old_name" ]]; then
  tmp="$(mktemp "${identity}.XXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  printf '%s\n%s\n%s\n' "$api" "$bearer" "$name" > "$tmp"
  mv -f "$tmp" "$identity"
fi
printf '%s\n' "$name"
