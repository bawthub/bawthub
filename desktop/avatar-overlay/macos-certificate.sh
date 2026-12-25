#!/bin/bash
# TASK-3949: make the certificate the Mac app is signed with (once; see
# macos-package.sh). A new one makes macOS ask every user for the microphone
# again. Prints the AVATAR_MAC_P12 value; the password comes from
# AVATAR_MAC_P12_PASSWORD. Uses the Mac's own openssl: codesign can't read
# newer ones' default p12 encryption.
set -euo pipefail
: "${AVATAR_MAC_P12_PASSWORD:?set a password for the certificate}"
openssl=/usr/bin/openssl
umask 077; tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/conf" <<'CONF'
[req]
distinguished_name = dn
x509_extensions = v3
prompt = no
[dn]
CN = BawtHub Avatar
[v3]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CONF
"$openssl" req -x509 -newkey rsa:2048 -nodes -days 9125 -config "$tmp/conf" -keyout "$tmp/key" -out "$tmp/crt" 2> /dev/null
"$openssl" pkcs12 -export -inkey "$tmp/key" -in "$tmp/crt" -out "$tmp/p12" -passout env:AVATAR_MAC_P12_PASSWORD
base64 < "$tmp/p12" | tr -d '\n'
