#!/bin/sh
# acme.sh provider for managed names. Do not persist the bearer in acme.sh's
# account config or put it in curl's argv; renewals re-read the mounted identity.

dns_bawthub_add() {
  _bawthub_dns PUT "$1" "$2"
}

dns_bawthub_rm() {
  _bawthub_dns DELETE "$1" "$2"
}

_bawthub_dns() (
  method=$1
  fqdn=${2%.}
  challenge=$3
  identity=/run/bawthub-lan-identity
  aliases=
  if ! { IFS= read -r api && IFS= read -r bearer && IFS= read -r name; } < "$identity"; then
    _err 'Managed HTTPS identity is missing or incomplete.'
    exit 1
  fi
  # Line 4: names this install had before, still served as redirects.
  aliases=$(sed -n '4p' "$identity")
  case "$api" in https://*) ;; *) exit 1 ;; esac
  case "${api#https://}" in ''|*[!A-Za-z0-9.:-]*) exit 1 ;; esac
  case "$bearer" in *[!a-f0-9]*) exit 1 ;; esac
  case "$name$aliases" in *[!a-z0-9.\ -]*) exit 1 ;; esac
  case "$challenge" in *[!A-Za-z0-9_-]*) exit 1 ;; esac
  # The install id is derived from the credential, as the name service does;
  # a friendly name no longer carries it.
  hash=$(printf 'bawthub-lan-name:v1:%s' "$bearer" | _digest sha256 hex | cut -c1-32)
  host=${fqdn#_acme-challenge.}
  ours=
  for candidate in $name $aliases; do [ "$host" = "$candidate" ] && ours=1; done
  case "$hash" in ''|*[!a-f0-9]*) exit 1 ;; esac
  if [ "${#hash}" -ne 32 ] || [ "${#bearer}" -ne 64 ] || [ "${#challenge}" -ne 43 ] ||
    [ "$fqdn" != "_acme-challenge.$host" ] || [ -z "$ours" ]; then
    _err 'Managed HTTPS refused an invalid or out-of-scope challenge.'
    exit 1
  fi
  id=i-$hash
  status=$(printf 'header = "Authorization: Bearer %s"\n' "$bearer" | curl -q --config - --proto '=https' \
    --silent --show-error --output /dev/null --write-out '%{http_code}' --connect-timeout 5 --max-time 45 \
    --request "$method" --header 'Content-Type: application/json' --data "{\"value\":\"$challenge\"}" \
    "$api/v1/installs/$id/acme-challenge?name=$host") || exit 1
  case "$status" in
    200) ;;
    429) _err 'Managed HTTPS issuance is temporarily rate limited; renewal will retry.'; exit 1 ;;
    *) _err "Managed HTTPS name service failed (HTTP $status)."; exit 1 ;;
  esac
)
