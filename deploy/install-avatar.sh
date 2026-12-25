#!/bin/bash
# install-avatar.sh - BawtHub desktop avatar for Mac (optional).
#
#   curl -fsSL https://github.com/bawthub/bawthub/releases/latest/download/install-avatar.sh | bash
#
# Installs the BawtHub Avatar app: your bot on the Mac desktop, connected to
# your BawtHub. It is separate from the BawtHub install itself (install.sh) and
# changes nothing else. To point it at your BawtHub on first run:
#
#   curl -fsSL .../install-avatar.sh | BAWTHUB_URL=https://bawthub.example.com bash
#
# Otherwise the avatar asks for it when it first opens.
# The release workflow stamps the two values below; an unstamped copy uses the
# latest bawthub/bawthub release.
RELEASE_REPO=''
RELEASE_TAG=''
set -euo pipefail

fail() { printf '\nCould not install the avatar: %s\n' "$1" >&2; exit 1; }

# Runs however the script ends. The old app is deleted only once an app is in
# place; if it cannot be put back it stays, and the message says where.
finish() {
  rm -rf "$tmp"
  [ -n "$app" ] || return 0
  if [ ! -e "$app" ] && [ -e "$old" ] && ! mv "$old" "$app"; then
    echo "Your previous avatar app is safe at $old. Run the install line again to put it back." >&2
  fi
  rm -rf "$new"
  if [ -e "$app" ]; then rm -rf "$old"; fi
}
tmp='' app='' new='' old=''

# In a function, so a download cut off half-way runs nothing.
main() {
  local repo="${RELEASE_REPO:-bawthub/bawthub}" base file=BawtHub-Avatar-Mac.app.tar.gz want got url config folder
  if [ -n "$RELEASE_TAG" ]; then base="https://github.com/$repo/releases/download/$RELEASE_TAG"
  else base="https://github.com/$repo/releases/latest/download"; fi
  base="${BAWTHUB_AVATAR_BASE:-$base}"

  [ "$(uname -s)" = Darwin ] || fail 'this one is for a Mac. On Windows use install-avatar.ps1.'
  [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || fail 'it needs macOS 13 or newer.'
  url="${BAWTHUB_URL:-}"
  if [ -n "$url" ]; then
    url="${url%/}"
    case "$url" in *://*) ;; *) url="https://$url" ;; esac
    [[ "$url" =~ ^https://[A-Za-z0-9.:_-]+$|^https://\[[0-9A-Fa-f:]+\](:[0-9]+)?$ ]] \
      || fail 'BAWTHUB_URL must be an https address, like https://bawthub.example.com'
  fi

  trap finish EXIT; trap 'exit 1' HUP INT TERM
  tmp="$(mktemp -d)"
  echo "BawtHub: downloading the avatar..."
  curl -fsSL -o "$tmp/$file" "$base/$file" || fail 'the download failed.'
  curl -fsSL -o "$tmp/sums" "$base/avatar-overlay.SHA256SUMS" || fail 'the download failed.'
  want="$(awk -v f="$file" '$2 == f || $2 == "*" f { print $1 }' "$tmp/sums")"
  [ -n "$want" ] || fail 'the release has no checksum for the avatar.'
  got="$(shasum -a 256 "$tmp/$file" | cut -d' ' -f1)"
  [ "$got" = "$want" ] || fail 'the download does not match the release checksum. Run the line again.'
  tar -xzf "$tmp/$file" -C "$tmp"

  folder=/Applications
  [ -w "$folder" ] || { folder="$HOME/Applications"; mkdir -p "$folder"; }
  # One install at a time: a lock on the folder itself, which macOS drops when this
  # run ends, however it ends. $app is set only once the lock is ours, so finish
  # never touches another run's files.
  exec 9< "$folder"
  perl -MFcntl=:flock -e 'open(my $f, "<&=", 9) or exit 1; exit(flock($f, LOCK_EX | LOCK_NB) ? 0 : 1)' \
    || fail 'another install is running. Run the line again when it is done.'
  app="$folder/BawtHub Avatar.app"
  new="$folder/.BawtHub Avatar.new" old="$folder/.BawtHub Avatar.old"
  # An earlier run was killed between the two moves below: put its app back first.
  if [ ! -e "$app" ] && [ -e "$old" ]; then mv "$old" "$app" || fail "could not restore $old."; fi
  rm -rf "$new" "$old"
  ditto "$tmp/BawtHub Avatar.app" "$new" || fail "could not write to $folder."
  if pkill -x bawthub-avatar-overlay 2> /dev/null; then sleep 1; fi
  if [ -e "$app" ]; then mv "$app" "$old" || fail "could not replace $app."; fi
  mv "$new" "$app" || fail "could not write to $folder."

  # The app opens the server in servers.json, or asks; seed it only when none is saved.
  config="$HOME/Library/Application Support/com.bawthub.avatar-overlay"
  if [ -n "$url" ] && [ ! -e "$config/servers.json" ]; then
    mkdir -p "$config"
    printf '{"recent":["%s"]}' "$url" > "$config/servers.json"
  fi
  open "$app"
  echo "BawtHub: the avatar is installed. Start it any time from $folder (BawtHub Avatar)."
}
main
