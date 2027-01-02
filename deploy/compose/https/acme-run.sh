#!/bin/sh
# https-acme entrypoint (docker-compose.https.yml).
#
#   acme-run.sh                issue the certificate for HTTPS_DOMAIN if it is
#                              missing, install it for https-edge, then run
#                              the renewal cron.
#   acme-run.sh render DOMAIN  (acme.sh reloadcmd) rewrite https-edge's config
#                              so Traefik reloads DOMAIN's new certificate.
#
# Each name's certificate lives in its own directory, and edge.yml records the
# name it serves. The healthcheck accepts only an edge.yml for HTTPS_DOMAIN,
# so after a name change nothing reports ready (and https-edge serves no
# certificate for the old name) until the new name's certificate is installed.
#
# DNS provider credentials arrive as environment from the tenant's 0600 env
# file. acme.sh keeps them in its own state volume for renewals; this script
# never prints them. HTTPS_ACME_ARGS adds acme.sh options (for example
# "--dnssleep 300" for a slow DNS provider).
set -eu

edge=/edge
config="$edge/dynamic/edge.yml"
identity=/run/bawthub-lan-identity

# A managed name's earlier names (identity line 4) stay on the certificate and
# redirect to the current name, so old bookmarks keep working.
aliases() {
  [ "${HTTPS_DNS_PROVIDER:-}" = dns_bawthub ] && [ -f "$identity" ] || return 0
  [ "$(sed -n '3p' "$identity")" = "$1" ] || return 0
  for each in $(sed -n '4p' "$identity"); do
    case "$each" in ''|*[!a-z0-9.-]*|"$1") ;; *) printf '%s\n' "$each" ;; esac
  done
}

render() {
  mkdir -p "$edge/dynamic"
  tmp="$edge/dynamic/.edge.yml.$$"
  rule=
  for each in $(aliases "$1"); do rule="${rule:+$rule || }Host(\`$each\`)"; done
  {
    cat <<EOF
# Written by acme-run.sh at $(date -u +%Y-%m-%dT%H:%M:%SZ); every rewrite makes Traefik reload the certificate.
# domain: $1
http:
  routers:
    bawthub:
      rule: PathPrefix(\`/\`)
      entryPoints: [websecure]
      service: bawthub
      tls: {}
EOF
    [ -z "$rule" ] || cat <<EOF
    previous-names:
      rule: $rule
      entryPoints: [websecure]
      middlewares: [to-current-name]
      service: bawthub
      tls: {}
  middlewares:
    to-current-name:
      redirectRegex:
        regex: '^https://[^/:]+(:[0-9]+)?/(.*)'
        replacement: 'https://$1\${1}/\${2}'
        # Temporary: a name can be renamed back to, and a cached 301 would loop.
        permanent: false
EOF
    cat <<EOF
  services:
    bawthub:
      loadBalancer:
        servers:
          - url: http://frontend:3000
tls:
  stores:
    default:
      defaultCertificate:
        certFile: $edge/certs/$1/fullchain.pem
        keyFile: $edge/certs/$1/key.pem
EOF
  } > "$tmp"
  mv -f "$tmp" "$config"
}

domain="${HTTPS_DOMAIN:?HTTPS_DOMAIN is not set}"

if [ "${1:-}" = render ]; then
  # A renewal of a name this tenant no longer uses never takes over.
  [ "${2:-}" = "$domain" ] || exit 0
  render "$domain"
  exit 0
fi

dns="${HTTPS_DNS_PROVIDER:?HTTPS_DNS_PROVIDER is not set}"
server="${HTTPS_ACME_SERVER:-letsencrypt}"

# Fail closed after a name change: stop serving the old certificate now.
# A rename is the exception: the previous name is now an alias of this one,
# so its certificate keeps serving until the new one is installed.
previous=$(sed -n 's/^# domain: //p' "$config" 2>/dev/null || true)
renamed=
for each in $(aliases "$domain"); do [ "$each" = "$previous" ] && renamed=1; done
if [ -f "$config" ] && [ "$previous" != "$domain" ] && [ -z "$renamed" ]; then
  echo "https: HTTPS_DOMAIN is now $domain; no longer serving the previous name's certificate"
  rm -f "$config"
fi
mkdir -p "$edge/certs/$domain"

# shellcheck disable=SC2086  # HTTPS_ACME_ARGS is a word list by design
set -- --server "$server" ${HTTPS_ACME_ARGS:-}
[ -z "${HTTPS_ACME_EMAIL:-}" ] || set -- "$@" --accountemail "$HTTPS_ACME_EMAIL"

# `acme.sh --remove` forgets a name but leaves its key, and --issue then refuses
# that name ("Domain key exists"). Clear such leftovers, so an address can be
# changed back to one used before.
for state in "/acme.sh/$domain" "/acme.sh/${domain}_ecc"; do
  [ ! -d "$state" ] || grep -q '^Le_Keylength=' "$state/$domain.conf" 2>/dev/null || rm -rf "$state"
done

# P-384 keys (TASK-5097). New certificates get one below. Installations from
# before it change in place, with no extra certificate: the account gets a new
# key now, and the certificate at its next renewal, whether that runs here or
# from the renewal cron (acme.sh then makes a new key each time). A server that
# refuses the account change keeps the old key and is asked again next start.
conf="/acme.sh/${domain}_ecc/$domain.conf"
if grep -q "^Le_Keylength='ec-256'" "$conf" 2>/dev/null; then
  sed -i -e '/^Le_ForceNewDomainKey=/d' -e "s/^Le_Keylength='ec-256'/Le_Keylength='ec-384'/" "$conf"
  echo "Le_ForceNewDomainKey='1'" >> "$conf"
  # A key acme.sh made in advance is P-256 too, and would be used first.
  rm -f "/acme.sh/${domain}_ecc/$domain.key.next"
  echo "https: the next renewal of $domain changes its key to P-384"
fi
account=$(sed -n "s|^Le_API='https://\([^/:']*\)[^/']*/\([^']*\)'.*|/acme.sh/ca/\1/\2/account.key|p" "$conf" 2>/dev/null || true)
if [ -n "$account" ] && [ -f "$account" ] && openssl ec -in "$account" -noout -text 2>/dev/null | grep -q prime256v1; then
  acme.sh --update-account-key --accountkeylength ec-384 "$@" || \
    echo "https: the certificate account keeps its old key for now" >&2
fi

names="-d $domain"
for each in $(aliases "$domain"); do names="$names -d $each"; done
echo "https: requesting a certificate for ${names#-d } from $server with $dns (skipped when a valid one exists)"
rc=0
# shellcheck disable=SC2086  # names is "-d NAME" pairs of validated host names
acme.sh --issue --dns "$dns" $names --keylength ec-384 --always-force-new-domain-key --accountkeylength ec-384 "$@" || rc=$?
# 0 issued; 2 a valid certificate already exists and is not due for renewal.
if [ "$rc" != 0 ] && [ "$rc" != 2 ]; then
  echo "https: no certificate for $domain (acme.sh exit $rc). Check HTTPS_DNS_PROVIDER, the credentials in HTTPS_DNS_ENV_FILE and that the domain's DNS is hosted there. Retrying in 30 minutes." >&2
  # Slow retries stay well inside the CA's failed-validation limits.
  sleep 1800
  exit 1
fi

# Installs now and after every renewal; the reload command makes Traefik pick
# the new files up. umask keeps the key readable only inside the edge volume.
umask 077
acme.sh --install-cert -d "$domain" "$@" \
  --fullchain-file "$edge/certs/$domain/fullchain.pem" \
  --key-file "$edge/certs/$domain/key.pem" \
  --reloadcmd "/bin/sh /bawthub/acme-run.sh render $domain"
umask 022
render "$domain"

# The new name works, so stop renewing names this tenant used before.
acme.sh --list --listraw | tail -n +2 | while IFS='|' read -r old keylength _; do
  [ -n "$old" ] && [ "$old" != "$domain" ] || continue
  case "$keylength" in *ec-*) ecc=--ecc ;; *) ecc= ;; esac
  # shellcheck disable=SC2086  # empty when the old certificate is RSA
  acme.sh --remove -d "$old" $ecc >/dev/null || true
  rm -rf "${edge:?}/certs/$old"
  echo "https: stopped renewing the previous name $old"
done
for dir in "$edge"/certs/*; do
  [ -d "$dir" ] && [ "${dir##*/}" != "$domain" ] && rm -rf "$dir"
done
rm -f "$edge/certs/fullchain.pem" "$edge/certs/key.pem"

echo "https: certificate for $domain installed; renewal checks run four times a day"
exec /entry.sh daemon
