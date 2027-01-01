#!/usr/bin/env bash
# backup.sh: nightly backup and restore for an installed BawtHub (TASK-4793).
# People and bots run it as `bh backup`; docs/INSTALL.md explains it to them.
#
# One backup is one flat folder named by its UTC time:
#   app.dump, frontend.dump   both databases (pg_dump -Fc)
#   volume-NAME.tar.gz        uploads, media, avatars, skills, bots' folders
#   llm-bawt-secret-key       opens the saved logins inside the databases
#   tenant.env, lan-name, https-dns.env   settings, kept for reference
#   backup.json, SHA256SUMS   what it is, and the check that it is intact
# It is written as NAME.ID.part and renamed only once complete, so a folder with
# its final name is always a whole backup. The second copy works the same way.
# ID is this installation's own mark, also in backup.json: only folders that
# carry it are ever removed, so two installations can share a place.
#
# State lives in .backup/ beside the manifest: config (present = on), the log,
# the last result. The app reads that result, not this folder: it is also
# written to the update runner's public folder, which the app already mounts.
# Works with macOS Bash 3.2. An update may replace this file while it runs, so
# everything is parsed before main starts.
set -Eeuo pipefail
umask 077
export LC_ALL=C COPYFILE_DISABLE=1

SCHEMA="bawthub.backup/v1"
# Every volume in deploy/compose is listed here or in tests/test_backup.py with
# the reason it is left out.
VOLUMES="frontend-storage app-media avatar-assets skill-sources bridge-dev bridge-claude workspace-files workspace-state"
STAMP_GLOB='[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z'
KEY_RE='^[A-Za-z0-9_-]{43}=$'
MARK=".bawthub-backups"
SELF="${BASH_SOURCE[0]}"

usage() {
  printf '%s\n' \
    'Usage: bh backup COMMAND' \
    '' \
    '  on [--to PLACE] [--at HH:MM] [--keep N] [--folder DIR]' \
    '                      Back up every night, and make the first backup now' \
    '  off                 Stop the nightly backup (saved backups stay)' \
    '  key FILE            Save your recovery file outside the backup folders' \
    '  run                 Make one backup now' \
    '  status [--json]     When the last good backup was, and what went wrong' \
    '  list                The backups on this computer' \
    '  check [FOLDER]      Prove a backup can be read back (default: the newest)' \
    '  restore FOLDER [--key-file FILE] [--yes] [--skip-safety-copy]' \
    '                      Put a backup back. Anything newer than it is lost' \
    '' \
    'PLACE is where the second copy goes, off this computer:' \
    '  /mnt/nas/bawthub           a folder on a network share or another drive' \
    '  alex@nas.local:backups     a folder on another computer, over SSH' \
    'Use --to none for no second copy. The defaults are 03:30, 7 backups and' \
    '~/bawthub-backups. Keep your recovery file separate from your backups.'
}

say() { printf '%s\n' "$*"; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
hash_files() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

# Ends the command. While a backup runs, the reason is also its recorded result.
RUNNING_BACKUP=0
die() {
  if (( RUNNING_BACKUP )); then RUNNING_BACKUP=0; write_status failed "$*"; fi
  printf 'bh backup: %s\n' "$*" >&2
  exit 1
}

# ── This installation ─────────────────────────────────────────────────────
load_install() {
  local paths key value
  DIR="${BAWTHUB_DIR:-$(cd "$(dirname "$SELF")/.." && pwd -P)}"
  MANIFEST="${TENANT_ENV:-$DIR/deploy/tenant.env}"
  [[ -f "$MANIFEST" ]] || die "no BawtHub installation at $DIR"
  TENANT="" SECRETS_DIR="" KEY_FILE="" DB_EXTERNAL=0 DB_USER="" DB_APP="" DB_FRONTEND=""
  paths="$(TENANT_ENV="$MANIFEST" bash "$DIR/deploy/bootstrap.sh" paths </dev/null)" || die "could not read this installation's settings"
  while IFS='=' read -r key value; do
    case "$key" in
      TENANT_NAME) TENANT="$value" ;; SECRETS_DIR) SECRETS_DIR="$value" ;;
      SECRET_KEY_FILE) KEY_FILE="$value" ;; EXTERNAL_DB) DB_EXTERNAL="$value" ;;
      DB_USER) DB_USER="$value" ;; DB_APP) DB_APP="$value" ;; DB_FRONTEND) DB_FRONTEND="$value" ;;
    esac
  done <<< "$paths"
  [[ "$TENANT" =~ ^[a-z0-9][a-z0-9_-]*$ && -n "$KEY_FILE" ]] || die "could not read this installation's settings"
  STATE="$(cd "$(dirname "$MANIFEST")" && pwd -P)/.backup"
  RUNNER_DIR="$(dirname "$STATE")/.update-runner"
  LOG="$STATE/backup.log"
  LABEL="com.bawthub.backup.$TENANT"
  UNIT="bawthub-backup-$TENANT"
  PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
  UNITS="$HOME/.config/systemd/user"
  HALF="$STATE/restoring"
  mkdir -p "$STATE"
  ID="$(state_value id)"
  if [[ ! "$ID" =~ ^[0-9a-f]{16}$ ]]; then
    ID="$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
    printf '%s' "$ID" > "$STATE/id"
  fi
  # Over SSH some systems leave this unset, and systemctl --user needs it.
  [[ -n "${XDG_RUNTIME_DIR:-}" || ! -d "/run/user/$(id -u)" ]] || export XDG_RUNTIME_DIR="/run/user/$(id -u)"
  load_config
}
need_local_database() {
  [[ "$DB_EXTERNAL" != 1 ]] || die "this installation keeps its databases on your own database server, so bh backup can't cover them. Back them up there, with $KEY_FILE."
  command -v docker >/dev/null || die "Docker isn't on the PATH"
}

# The config is read as data, never sourced.
load_config() {
  local key value
  ENABLED=0 AT=03:30 KEEP=7 FOLDER="$HOME/bawthub-backups/$TENANT" TO="" JOB_PATH="$PATH"
  [[ -f "$STATE/config" ]] || return 0
  ENABLED=1
  while IFS='=' read -r key value; do
    case "$key" in AT) AT="$value" ;; KEEP) KEEP="$value" ;; FOLDER) FOLDER="$value" ;; TO) TO="$value" ;;
      JOB_PATH) JOB_PATH="$value" ;;
      DOCKER_HOST) DOCKER_HOST="${DOCKER_HOST:-$value}"; export DOCKER_HOST ;;
      DOCKER_CONTEXT) DOCKER_CONTEXT="${DOCKER_CONTEXT:-$value}"; export DOCKER_CONTEXT ;;
    esac
  done < "$STATE/config"
}
# Which Docker this installation is on. Kept in the config, because the nightly
# job and the installer that renews it don't get it from bh.
docker_env() {
  [[ -z "${DOCKER_HOST:-}" ]] || printf 'DOCKER_HOST=%s\n' "$DOCKER_HOST"
  [[ -z "${DOCKER_CONTEXT:-}" ]] || printf 'DOCKER_CONTEXT=%s\n' "$DOCKER_CONTEXT"
}
save_config() {
  {
    printf 'AT=%s\nKEEP=%s\nFOLDER=%s\nTO=%s\nJOB_PATH=%s\n' "$AT" "$KEEP" "$FOLDER" "$TO" "$JOB_PATH"
    docker_env
  } > "$STATE/config.tmp"
  mv -f "$STATE/config.tmp" "$STATE/config"
  ENABLED=1
}

# ── The recorded result ───────────────────────────────────────────────────
json_str() { # null when empty
  local s="$1"
  [[ -n "$s" ]] || { printf null; return; }
  s="${s//\\/\\\\}"; s="${s//\"/\\\"}"
  s="$(printf '%s' "$s" | tr '\000-\037' ' ')"
  printf '"%s"' "$s"
}
state_value() { cat "$STATE/$1" 2>/dev/null || true; }
status_json() {
  printf '{"schema":"%s","enabled":%s,"at":%s,"keep":%s,"folder":%s,"second_copy":%s,' \
    "$SCHEMA" "$( (( ENABLED )) && printf true || printf false )" "$(json_str "$AT")" "$KEEP" "$(json_str "$FOLDER")" "$(json_str "$TO")"
  printf '"state":%s,"started_at":%s,"finished_at":%s,"message":%s,' \
    "$(json_str "$(state_value state)")" "$(json_str "$(state_value started)")" \
    "$(json_str "$(state_value finished)")" "$(json_str "$(state_value message)")"
  printf '"last_good_at":%s,"last_good_name":%s,"last_good_kib":%s,"last_second_copy_at":%s,"enabled_at":%s}\n' \
    "$(json_str "$(state_value good-at)")" "$(json_str "$(state_value good-name)")" \
    "$(n="$(state_value good-kib)"; printf '%s' "${n:-null}")" "$(json_str "$(state_value copy-at)")" \
    "$(json_str "$(state_value enabled-at)")"
}
publish_status() {
  local out="$RUNNER_DIR/public"
  [[ -d "$out" ]] || return 0
  { status_json > "$out/.backup.json.$$" && chmod 644 "$out/.backup.json.$$" && mv -f "$out/.backup.json.$$" "$out/backup.json"; } || true
}
write_status() { # STATE [MESSAGE]
  printf '%s' "$1" > "$STATE/state"
  printf '%s' "${2:-}" > "$STATE/message"
  if [[ "$1" == running ]]; then now > "$STATE/started"; : > "$STATE/finished"; else now > "$STATE/finished"; fi
  publish_status
}

# ── Docker ────────────────────────────────────────────────────────────────
container() { # SERVICE [docker ps options]
  local service="$1"; shift
  docker ps -q --no-trunc "$@" --filter "label=com.docker.compose.project=$TENANT" \
    --filter "label=com.docker.compose.service=$service" --filter label=com.docker.compose.oneoff=False | head -n 1
}
no_docker() {
  case "$(docker ps -q 2>&1 || true)" in
    # The nightly job runs in the user's background session, which keeps the
    # groups it started with: bh can work in a terminal while this is refused.
    *"permission denied"*) die "this user can't use Docker in the background yet. If you were just added to the docker group, restart this computer, then run: bh backup on" ;;
  esac
  die "Docker isn't answering"
}
find_postgres() { # [docker ps options]; sets PG and the image the file copies run on
  PG="$(container postgres "$@")" || no_docker
  [[ -n "$PG" ]] || die "BawtHub's database isn't running. Start BawtHub with: bh start"
  PG_IMAGE="$(docker inspect --format '{{.Image}}' "$PG")" || no_docker
}
pg() { docker exec -i "$PG" "$@"; }
sql() { pg psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
# A one-off container on the database's own image, so it needs no download. Its
# output is the data itself: without --log-driver none Docker would also write
# all of it to a log file.
in_volume() { # VOLUME MODE COMMAND...
  local volume="$1" mode="$2" program="$3"; shift 3
  docker run --rm -i --network none --log-driver none --user 0 \
    -v "${TENANT}_$volume:/data:$mode" --entrypoint "$program" "$PG_IMAGE" "$@"
}
volume_exists() { docker volume inspect "${TENANT}_$1" >/dev/null 2>&1; }
installed_version() {
  local id
  id="$(container frontend -a)" || return 0
  [[ -z "$id" ]] || docker inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$id" 2>/dev/null || true
}

# One backup or restore at a time. Each one first leaves its own mark, then
# looks for others: two that start together may both give up, but they can
# never both go on, and no one has to take over a lock left by a power loss.
WORK=""
lock_holder() { # a backup or restore that is running, other than this one
  local file pid args
  for file in "$STATE/.running"/*; do
    pid="${file##*/}"
    [[ "$pid" =~ ^[0-9]+$ && "$pid" != "$$" ]] && kill -0 "$pid" 2>/dev/null || continue
    # After a restart of the computer the number may belong to something else.
    args="$(ps -p "$pid" -o args= 2>/dev/null || true)"
    case "$args" in ''|*backup.sh*) printf '%s' "$pid"; return ;; esac
  done
}
take_lock() {
  mkdir -p "$STATE/.running"
  : > "$STATE/.running/$$"
  if [[ -n "$(lock_holder)" ]]; then
    rm -f -- "$STATE/.running/$$"
    die "a backup or restore is already running"
  fi
  trap cleanup EXIT
  trap 'exit 1' INT TERM HUP
  # A check or an interactive restore may still be using its own snapshot.
  local tmp owner
  for tmp in "$STATE"/.current-recovery.*; do
    [[ -f "$tmp" ]] || continue
    owner="${tmp##*/.current-recovery.}"
    owner="${owner%%.*}"
    if [[ "$owner" =~ ^[0-9]+$ ]] && kill -0 "$owner" 2>/dev/null; then continue; fi
    rm -f -- "$tmp"
  done
}
RESTORE_UNDO=0
PAIR=''
clear_pair() { [[ -z "$PAIR" ]] || rm -f -- "$PAIR"; }
cleanup() {
  (( ! RUNNING_BACKUP )) || { RUNNING_BACKUP=0; write_status failed "The backup stopped before it finished. Details are in $LOG"; }
  [[ -z "$WORK" ]] || rm -rf -- "$WORK"
  clear_pair
  (( ! RESTORE_UNDO )) || undo_restore
  rm -f -- "$STATE/.running/$$"
}

# ── The second copy: DEST runs a script inside the chosen folder ──────────
is_ssh() { [[ "$TO" =~ ^([A-Za-z0-9._-]+@)?[A-Za-z0-9._-]+:[^:]+$ ]]; }
validate_to() {
  [[ -n "$TO" ]] || return 0
  if [[ "$TO" =~ ^[A-Za-z]:[\\/] ]]; then
    die "use the Linux name of that Windows folder: /mnt/$(printf '%s' "${TO%%:*}" | tr '[:upper:]' '[:lower:]')/..."
  elif [[ "$TO" == /* ]]; then
    case "$TO/" in "$FOLDER"/*) die "the second copy needs its own folder, not $FOLDER" ;; esac
  elif is_ssh; then
    [[ "$TO" != -* && "${TO#*:}" =~ ^[A-Za-z0-9._/~][A-Za-z0-9._/~-]*$ ]] || die "the folder on the other computer can only use letters, digits, and . _ - / ~"
  else
    die "--to takes a full folder path, or user@computer:folder"
  fi
}
ssh_to() { ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=30 "${TO%%:*}" "umask 077; $1"; }
dest() { # SCRIPT (POSIX sh, run inside the folder)
  if is_ssh; then ssh_to "cd ${TO#*:} && { $1; }"; else ( cd "$TO" && sh -c "$1" ); fi
}
prepare_dest() {
  if is_ssh; then ssh_to "mkdir -p ${TO#*:}" </dev/null || die "could not make the folder on ${TO%%:*}. This computer must be able to run \"ssh ${TO%%:*}\" without being asked for a password."
  else mkdir -p "$TO" || die "could not make the folder $TO"; fi
  # The mark tells the real folder from an empty mount point on a night when
  # the drive or share isn't connected.
  dest "chmod 700 . 2>/dev/null; : > $MARK" </dev/null || die "could not write in $TO"
  if ! is_ssh && [[ "$(disk_of "$TO")" == "$(disk_of "$FOLDER")" ]]; then
    say "Note: $TO is on the same disk as the first copy. It only survives a dead disk if something, such as a sync app, copies that folder elsewhere."
  fi
}
disk_of() { df -Pk "$1" | awk 'END { print $1 }'; }
free_kib() { awk 'END { print $4 }'; }

send_copy() { # NAME KIB
  local name="$1" kib="$2" free part="$1.$ID.part"
  dest "test -f $MARK" </dev/null || { REPLY="$TO isn't reachable, or isn't the folder it was (is the drive or share connected?)"; return 1; }
  free="$(dest 'df -Pk .' </dev/null | free_kib)" || free=""
  if [[ "$free" =~ ^[0-9]+$ ]] && (( free < kib + 1024 )); then REPLY="there isn't enough room in $TO"; return 1; fi
  tar -C "$FOLDER/$name" -cf - . | dest "rm -rf ./$STAMP_GLOB.$ID.part && test ! -e $name && mkdir $part && tar -C $part -xmf -" \
    || { REPLY="copying to $TO stopped"; return 1; }
  # Read back from there, so a bad cable or share is found tonight.
  dest "cd $part && { sha256sum -c SHA256SUMS || shasum -a 256 -c SHA256SUMS; } >/dev/null 2>&1 && cd .. && mv $part $name" </dev/null \
    || { REPLY="the copy in $TO doesn't match the original"; return 1; }
  dest "$(prune_script)" </dev/null || true
}
# Removes all but the newest KEEP of this installation's own backups in the
# current folder. Anything else there, however it is named, isn't ours to judge.
prune_script() {
  printf '%s' "ls -d $STAMP_GLOB 2>/dev/null | sort -r | while read -r old; do ! grep -q '\"install\":\"$ID\"' \"./\$old/backup.json\" 2>/dev/null || echo \"\$old\"; done \
    | tail -n +$((KEEP + 1)) | while read -r old; do rm -rf \"./\$old\"; done"
}

# Pin the helper to the installed image, even during an interrupted restore
# where the frontend is stopped. Never pass key material via argv or env.
find_crypt() {
  local web
  web="$(container frontend -a)" || no_docker
  [[ -n "$web" ]] || die "no installed BawtHub image to open encrypted backups. Run bh update first."
  CRYPT_IMAGE="$(docker inspect --format '{{.Image}}' "$web")" || no_docker
}

valid_key() {
  [[ -f "$1" && -r "$1" ]] &&
    awk 'NR != 1 || length != 44 || !/^[A-Za-z0-9_-]+=$/ {exit 1} END {if (!NR) exit 1}' "$1"
}

crypt_stream() { # encrypt|decrypt KEY_FILE; input and output are binary
  # Read exactly the key, not its optional newline. A short key must fail
  # rather than consuming part of the stream and producing unusable data.
  { awk 'NR==5 && length($0)==44 {printf "%s", $0; ok=1} END {exit !ok}' "$2" && cat; } | docker run --rm -i --network none \
    --read-only --cap-drop ALL --security-opt no-new-privileges --log-driver none \
    --entrypoint /usr/local/bin/bh-crypt "$CRYPT_IMAGE" "$1"
}

# ── Making a backup ───────────────────────────────────────────────────────
backups_in() { # newest first
  find "$1" -mindepth 1 -maxdepth 1 -type d -name "$STAMP_GLOB" 2>/dev/null | sort -r
}
wait_for_update() { # an update restarts the database; let it finish first
  local pid tries=0
  while pid="$(cat "$RUNNER_DIR/.running/pid" 2>/dev/null)" && [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; do
    (( tries++ < 120 )) || die "an update was still running after an hour"
    sleep 30
  done
}
need_room() { # needs $1 (a folder); the last backup's size, or the size of the data
  local need db size volume free
  need="$(state_value good-kib)"
  if [[ "$need" =~ ^[0-9]+$ ]]; then need=$((need + need / 5))
  else
    need=0
    for db in "$DB_APP" "$DB_FRONTEND"; do
      size="$(sql -c "SELECT pg_database_size('$db') / 1024" </dev/null)" || die "could not read the size of the databases"
      need=$((need + size))
    done
    for volume in $VOLUMES; do
      volume_exists "$volume" || continue
      size="$(in_volume "$volume" ro du -sk /data </dev/null | awk '{ print $1 }')" || die "could not read the size of BawtHub's files"
      need=$((need + size))
    done
  fi
  free="$(df -Pk "$1" | free_kib)"
  (( free >= need )) || die "there isn't enough room in $1: this backup needs up to $((need / 1024 + 1)) MB, and $((free / 1024)) MB is free"
}

key_digest() { sed -n '4,5p' "$1" | hash_files | cut -d ' ' -f1; }
current_pair() { # under take_lock; app-config is deliberately not archived
  local generate="$1"
  valid_key "$KEY_FILE" || die 'cannot read the encryption key'
  PAIR="$(mktemp "$STATE/.current-recovery.$$.XXXXXXXX")"
  if (( generate )); then
    in_volume app-config rw sh -ec '
      umask 077
      if ! test -e /data/backup.key; then
        tmp=$(mktemp /data/.key.XXXXXXXX)
        head -c 32 /dev/urandom | base64 | tr "+/" "-_" > "$tmp"
        chown --reference=/data "$tmp"
        ln "$tmp" /data/backup.key || test -f /data/backup.key
        rm -f "$tmp"
      fi' </dev/null || die 'could not create a backup key'
  fi
  {
    printf 'BawtHub recovery v1\nInstallation: %s\nCreated: %s\n' "$TENANT" "$(date -u +%F)"
    head -c 44 < "$KEY_FILE"
    printf '\n'
    in_volume app-config ro sh -ec 'if test -e /data/backup.key; then cat /data/backup.key; fi' </dev/null || die 'could not read the backup key'
  } > "$PAIR"
  if [[ "$(wc -l < "$PAIR")" -eq 4 && -n "$(sed -n '5p' "$PAIR")" ]]; then printf '\n' >> "$PAIR"; fi
}
valid_pair() {
  # Ubuntu 22.04 and Debian 12 mawk do not support interval expressions.
  [[ -f "$1" && -r "$1" ]] && awk '
    NR==1 && $0!="BawtHub recovery v1" {bad=1}
    NR==2 && !/^Installation: .+/ {bad=1}
    NR==3 && !/^Created: .+/ {bad=1}
    NR>=4 && (length != 44 || !/^[A-Za-z0-9_-]+=$/) {bad=1}
    END {exit (bad || NR!=5)}' "$1"
}
saved_digest() {
  in_volume app-config ro sh -c 'if test -e /data/backup-key-saved; then cat /data/backup-key-saved; fi' </dev/null
}
key_saved() {
  local saved
  saved="$(saved_digest)" || die 'could not check whether the key was saved'
  if valid_pair "$PAIR" && [[ "$saved" == "$(key_digest "$PAIR")" ]]; then
    : > "$STATE/encryption-required"
    return 0
  fi
  [[ ! -e "$STATE/encryption-required" && -z "$saved" ]] || die 'the recovery keys changed. Save a new recovery file in Settings before backing up.'
  return 1
}
mark_saved() {
  key_digest "$1" | in_volume app-config rw sh -ec '
    umask 077
    tmp=$(mktemp /data/.saved.XXXXXXXX)
    cat > "$tmp"
    chown --reference=/data "$tmp"
    mv -f "$tmp" /data/backup-key-saved'
}
cmd_key() {
  [[ $# == 1 && -n "$1" ]] || die 'usage: bh backup key FILE'
  local target="$1" dir
  [[ "$target" == /* ]] || target="$PWD/$target"
  dir="$(cd "$(dirname "$target")" && pwd -P)" || die 'choose an existing private folder'
  [[ ! -e "$target" && ! -L "$target" ]] || die 'choose a new file for the key'
  local place
  for place in "$FOLDER" "$TO"; do
    [[ -d "$place" ]] || continue
    place="$(cd "$place" && pwd -P)"
    [[ "$dir/" != "$place/"* ]] || die 'keep the key outside your backup folders'
  done
  find_postgres -a
  take_lock
  current_pair 1
  valid_pair "$PAIR" || die 'could not read both recovery keys'
  ( set -C; cat "$PAIR" > "$target" ) && cmp -s "$PAIR" "$target" || die 'could not save the key'
  sync
  mark_saved "$PAIR" || die 'key saved but could not enable encryption; try again with a new filename'
  : > "$STATE/encryption-required"
  say 'Key saved. Store it apart from this computer and your backups. Without either copy, nobody can recover your chats or saved logins.'
  say 'Older backups, including second copies, still contain the key. Protect them until you delete them or they expire.'
}

save_stream() { # NAME; never stage plaintext in the backup destination
  if (( encrypted )); then
    crypt_stream encrypt "$PAIR" > "$WORK/$1.age"
  else
    cat > "$WORK/$1"
  fi
}

read_stream() {
  if (( encrypted )); then
    crypt_stream decrypt "$PAIR" < "$WORK/$1.age"
  else
    cat "$WORK/$1"
  fi
}

archive_volume() {
  local rc=0
  # tar 1 = a file changed while it was read, normal while bots work.
  # Accept that only here: an encryptor exiting 1 is always a failure.
  in_volume "$1" ro tar --numeric-owner --exclude=./.bawthub-restore --exclude='./.sent/private-*' -C /data -czf - . </dev/null || rc=$?
  (( rc <= 1 ))
}

make_backup() { # PARENT; sets NAME and KIB
  local parent="$1" volume which version kept="" file encrypted=0
  valid_key "$KEY_FILE" || die "the key that opens saved logins isn't valid ($KEY_FILE)"
  find_postgres
  if [[ "$parent" == "$FOLDER/before-restore" ]]; then
    current_pair 1
    valid_pair "$PAIR" || die 'cannot save the keys for the safety copy'
    retain_pair "$PAIR"
    encrypted=1
  else
    current_pair 0
    if key_saved; then encrypted=1; fi
  fi
  if (( encrypted )); then
    find_crypt
  else
    say 'Warning: this backup includes the key. Save your key separately in Settings to encrypt future backups.'
  fi
  mkdir -p "$parent" || die "could not make the folder $parent"
  chmod 700 "$parent"
  find "$parent" -mindepth 1 -maxdepth 1 -type d -name "$STAMP_GLOB.$ID.part" -exec rm -rf -- {} +
  need_room "$parent"
  NAME="$(date -u +%Y%m%dT%H%M%SZ)"
  [[ ! -e "$parent/$NAME" ]] || die "a backup named $NAME already exists"
  WORK="$parent/$NAME.$ID.part"
  mkdir "$WORK"

  say "Saving the databases"
  pg pg_dump -U "$DB_USER" -Fc -x "$DB_APP" </dev/null | save_stream app.dump || die "could not save the $DB_APP database"
  pg pg_dump -U "$DB_USER" -Fc -x "$DB_FRONTEND" </dev/null | save_stream frontend.dump || die "could not save the $DB_FRONTEND database"

  for volume in $VOLUMES; do
    volume_exists "$volume" || { say "No $volume here, skipped"; continue; }
    say "Saving $volume"
    archive_volume "$volume" | save_stream "volume-$volume.tar.gz" || die "could not save $volume"
    read_stream "volume-$volume.tar.gz" | gzip -t || die "could not save $volume"
    kept="$kept${kept:+,}\"$volume\""
  done

  say "Saving settings"
  if (( ! encrypted )); then
    cp "$KEY_FILE" "$WORK/llm-bawt-secret-key" || die "could not save the key that opens the saved logins ($KEY_FILE)"
  fi
  # Older manifests can also contain an inline copy of the root key.
  sed -E '/^[[:space:]]*(export[[:space:]]+)?LLM_BAWT_SECRET_KEY[[:space:]]*=/d' "$MANIFEST" | save_stream tenant.env || die "could not save the settings"
  for file in .lan-name https-dns.env; do
    [[ ! -f "$SECRETS_DIR/$file" ]] || save_stream "${file#.}" < "$SECRETS_DIR/$file" || die "could not save $SECRETS_DIR/$file"
  done
  chmod 600 "$WORK"/*

  # Reading a dump's table of contents fails on a cut-off file.
  for which in app frontend; do
    read_stream "$which.dump" | { pg pg_restore --list >/dev/null && cat >/dev/null; } || die "the saved $which database can't be read back"
  done
  version="$(installed_version)"
  if (( encrypted )); then
    printf '{"schema":"bawthub.backup/v2","install":"%s","key":"%s"}\n' "$ID" "$(key_digest "$PAIR")" > "$WORK/backup.json"
    # Authenticate the public index and all ciphertext names and hashes.
    # SHA256SUMS remains for the second destination's independent read-back.
    (
      cd "$WORK" || exit 1
      printf '{"schema":"bawthub.backup/v2","tenant":"%s","created_at":"%s","version":%s,"volumes":[%s]}\n' \
        "$TENANT" "$(now)" "$(json_str "$version")" "$kept" &&
        hash_files -- backup.json *.age
    ) | crypt_stream encrypt "$PAIR" > "$WORK/.sealed" || die 'could not seal the backup'
    mv "$WORK/.sealed" "$WORK/manifest.age"
    crypt_stream decrypt "$PAIR" < "$WORK/manifest.age" >/dev/null || die 'could not verify the encrypted manifest'
  else
    printf '{"schema":"%s","tenant":"%s","install":"%s","created_at":"%s","version":%s,"volumes":[%s]}\n' \
      "$SCHEMA" "$TENANT" "$ID" "$(now)" "$(json_str "$version")" "$kept" > "$WORK/backup.json"
  fi
  ( cd "$WORK" && hash_files -- * > .sums && mv .sums SHA256SUMS ) || die "could not finish the backup"
  sync
  mv "$WORK" "$parent/$NAME" || die "could not finish the backup"
  WORK=""
  KIB="$(du -sk "$parent/$NAME" | awk '{ print $1 }')"
}

run_backup() {
  local message
  need_local_database
  take_lock
  RUNNING_BACKUP=1
  write_status running
  [[ ! -f "$HALF" ]] || die "a restore didn't finish, so there is nothing whole to back up. $(half_help)"
  # Keep a locked or idle Mac awake until this ends.
  if [[ "$(uname -s)" == Darwin ]] && command -v caffeinate >/dev/null; then
    caffeinate -s -i -w "$$" </dev/null >/dev/null 2>&1 &
  fi
  wait_for_update
  make_backup "$FOLDER"
  now > "$STATE/good-at"; printf '%s' "$NAME" > "$STATE/good-name"; printf '%s' "$KIB" > "$STATE/good-kib"
  ( cd "$FOLDER" && sh -c "$(prune_script)" )
  message="Saved $((KIB / 1024 + 1)) MB in $FOLDER/$NAME"
  if [[ -n "$TO" ]]; then
    say "Copying to $TO"
    REPLY=""
    send_copy "$NAME" "$KIB" || die "Tonight's backup is on this computer, but not in the second place: $REPLY."
    now > "$STATE/copy-at"
    message+=", with a second copy in $TO"
  fi
  RUNNING_BACKUP=0
  write_status ok "$message"
  say "$message"
}
log_run() { # the nightly run: everything goes to the log
  : > "$LOG"
  exec >> "$LOG" 2>&1
  say "Backup started $(now)"
  run_backup
}

# ── The nightly schedule ──────────────────────────────────────────────────
xml() { local s="$1"; s="${s//&/&amp;}"; s="${s//</&lt;}"; s="${s//>/&gt;}"; printf '%s' "$s"; }
unit_quote() { local s="${1//\\/\\\\}"; s="${s//\"/\\\"}"; printf '"%s"' "${s//%/%%}"; }
job_env() { # NAME=VALUE lines the job needs, as they are now
  printf 'PATH=%s\nHOME=%s\nBAWTHUB_DIR=%s\nTENANT_ENV=%s\n' "$JOB_PATH" "$HOME" "$DIR" "$MANIFEST"
  docker_env
}
write_changed() { # replace FILE with stdin only if different; 0 = changed
  mkdir -p "$(dirname "$1")"
  cat > "$1.tmp.$$"
  if [[ -f "$1" ]] && cmp -s "$1.tmp.$$" "$1"; then rm -f "$1.tmp.$$"; return 1; fi
  mv -f "$1.tmp.$$" "$1"
}
schedule() {
  local script="$DIR/deploy/backup.sh" bash_bin line changed=0 hour minute
  bash_bin="$(command -v bash)"
  hour=$((10#${AT%:*})) minute=$((10#${AT#*:}))
  if [[ "$(uname -s)" == Darwin ]]; then
    launchctl print "gui/$(id -u)" >/dev/null 2>&1 || die "the nightly backup needs you to be logged in to this Mac's desktop. Log in, then run this again."
    {
      printf '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
      printf '<plist version="1.0">\n<dict>\n  <key>Label</key><string>%s</string>\n' "$(xml "$LABEL")"
      printf '  <key>ProgramArguments</key>\n  <array><string>%s</string><string>%s</string><string>_nightly</string></array>\n' "$(xml "$bash_bin")" "$(xml "$script")"
      printf '  <key>StartCalendarInterval</key>\n  <dict><key>Hour</key><integer>%s</integer><key>Minute</key><integer>%s</integer></dict>\n' "$hour" "$minute"
      printf '  <key>EnvironmentVariables</key>\n  <dict>\n'
      job_env | while IFS= read -r line; do printf '    <key>%s</key><string>%s</string>\n' "${line%%=*}" "$(xml "${line#*=}")"; done
      printf '  </dict>\n  <key>StandardErrorPath</key><string>%s</string>\n</dict>\n</plist>\n' "$(xml "$STATE/job.err")"
    } | write_changed "$PLIST" && changed=1
    # Reloading would stop a backup that is running; the next start reloads it.
    if (( changed )) || ! launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then
      launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
      launchctl bootstrap "gui/$(id -u)" "$PLIST" || die "macOS did not accept the nightly schedule"
    fi
  elif command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then
    {
      printf '[Unit]\nDescription=BawtHub %s: nightly backup\n\n[Service]\nType=oneshot\nTimeoutStartSec=infinity\nNice=10\n' "$TENANT"
      job_env | while IFS= read -r line; do printf 'Environment=%s\n' "$(unit_quote "$line")"; done
      printf 'ExecStart=:%s %s _nightly\n' "$(unit_quote "$bash_bin")" "$(unit_quote "$script")"
    } | write_changed "$UNITS/$UNIT.service" && changed=1
    # Persistent: a computer that was off at that time runs it when it is back.
    printf '[Unit]\nDescription=BawtHub %s: nightly backup time\n\n[Timer]\nOnCalendar=*-*-* %02d:%02d:00\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n' \
      "$TENANT" "$hour" "$minute" | write_changed "$UNITS/$UNIT.timer" && changed=1
    (( ! changed )) || systemctl --user daemon-reload || die "systemd did not accept the nightly schedule"
    systemctl --user enable "$UNIT.timer" >/dev/null 2>&1 || die "systemd did not accept the nightly schedule"
    if (( changed )); then systemctl --user restart "$UNIT.timer"; else systemctl --user start "$UNIT.timer"; fi || die "systemd did not accept the nightly schedule"
    # Keep it running while nobody is logged in.
    loginctl enable-linger "$(id -un)" >/dev/null 2>&1 || say "Note: this only runs while you are logged in (loginctl enable-linger was refused)."
  else
    die "this computer has no systemd user session, so nothing can start a nightly backup. bh backup run makes one by hand."
  fi
}
unschedule() {
  if [[ "$(uname -s)" == Darwin ]]; then
    launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
    rm -f -- "$PLIST"
  elif [[ -f "$UNITS/$UNIT.timer" || -f "$UNITS/$UNIT.service" ]]; then
    systemctl --user disable --now "$UNIT.timer" >/dev/null 2>&1 || true
    rm -f -- "$UNITS/$UNIT.timer" "$UNITS/$UNIT.service"
    systemctl --user daemon-reload >/dev/null 2>&1 || true
  fi
}
# The first backup goes through the scheduler, not this terminal: that proves
# what the night will do, with its PATH, its SSH keys and, on a Mac, its
# permission to use the drive.
run_scheduled() {
  local idle=0
  rm -f -- "$STATE/finished"
  if [[ "$(uname -s)" == Darwin ]]; then launchctl kickstart "gui/$(id -u)/$LABEL" >/dev/null
  else systemctl --user start --no-block "$UNIT.service"; fi || die "could not start the first backup"
  while [[ ! -s "$STATE/finished" ]]; do
    sleep 1
    if [[ -n "$(lock_holder)" ]]; then idle=0
    elif (( idle++ > 20 )); then die "the nightly backup is on, but it did not start. Look in $LOG and $STATE/job.err"; fi
  done
}

cmd_on() {
  local value to_given=0
  need_local_database
  while (( $# )); do
    case "$1" in --to|--at|--keep|--folder) ;; *) die "unknown option: $1 (see bh backup --help)" ;; esac
    (( $# >= 2 )) && [[ -n "$2" ]] || die "$1 needs a value"
    value="$2"
    [[ "$value" != *$'\n'* ]] || die "$1 can't contain a line break"
    case "$1" in
      --to) to_given=1; TO="${value%/}"; [[ "$TO" != none ]] || TO="" ;;
      --at) [[ "$value" =~ ^([01]?[0-9]|2[0-3]):[0-5][0-9]$ ]] || die "--at takes a time such as 03:30"; AT="$(printf '%02d:%02d' "$((10#${value%:*}))" "$((10#${value#*:}))")" ;;
      --keep) [[ "$value" =~ ^[1-9][0-9]{0,2}$ ]] || die "--keep takes a number from 1 to 999"; KEEP="$value" ;;
      --folder) [[ "$value" == /* ]] || die "--folder takes a full path"; FOLDER="${value%/}" ;;
    esac
    shift 2
  done
  case "$FOLDER/" in "$DIR"/*) die "keep backups outside $DIR: removing BawtHub erases that folder" ;; esac
  validate_to
  mkdir -p "$FOLDER" && chmod 700 "$FOLDER" || die "could not make the folder $FOLDER"
  [[ -z "$TO" ]] || prepare_dest
  save_config
  now > "$STATE/enabled-at"
  schedule
  publish_status
  say "BawtHub will back up every night at $AT. Making the first backup now..."
  run_scheduled
  [[ "$(state_value state)" == ok ]] || die "the nightly backup is on, but the first one failed: $(state_value message)"
  state_value message; printf '\n'
  cmd_check "$FOLDER/$(state_value good-name)"
  if [[ -z "$TO" ]]; then
    say "There is no second copy: a dead disk or a stolen computer takes these backups with it."
    (( to_given )) || say "Choose a place for one with: bh backup on --to PLACE"
  fi
  say 'Keep backups private and store the recovery file separately.'
}
cmd_off() {
  unschedule
  rm -f -- "$STATE/config"
  ENABLED=0
  publish_status
  say "The nightly backup is off. The backups in $FOLDER are still there."
}
cmd_status() {
  local state good
  if [[ "${1:-}" == --json ]]; then status_json; return; fi
  if (( ENABLED )); then say "Nightly backup: on, every night at $AT"; else say "Nightly backup: off"; fi
  good="$(state_value good-at)"
  say "Last good backup: ${good:-never}${good:+ ($FOLDER/$(state_value good-name))}"
  if (( ENABLED )); then
    say "Second copy: ${TO:-none}$( [[ -z "$TO" ]] || { c="$(state_value copy-at)"; printf ', last made %s' "${c:-never}"; } )"
  fi
  [[ ! -f "$HALF" ]] || say "A restore didn't finish, so BawtHub is stopped. $(half_help)"
  state="$(state_value state)"
  case "$state" in
    failed) say "The last try failed: $(state_value message)" ;;
    running) say "A backup started $(state_value started) and hasn't finished." ;;
  esac
}
cmd_list() {
  local dir
  backups_in "$FOLDER" | while IFS= read -r dir; do printf '%s  %s MB\n' "$dir" "$(( $(du -sk "$dir" | awk '{ print $1 }') / 1024 + 1 ))"; done
}

# ── Checking and restoring ────────────────────────────────────────────────
retain_pair() {
  local digest tmp
  digest="$(key_digest "$1")"
  [[ "$digest" =~ ^[0-9a-f]{64}$ ]] || die 'could not identify recovery file'
  mkdir -p "$STATE/keys"
  tmp="$(mktemp "$STATE/keys/.pair.XXXXXXXX")"
  cat "$1" > "$tmp"
  mv -f "$tmp" "$STATE/keys/$digest"
  # Keeping a safety copy locally does not mean the owner saved it elsewhere.
  # Remember previous confirmation across the swap, including interrupted undo.
  if [[ "${2:-}" == supplied ]] || [[ "$(saved_digest)" == "$digest" ]]; then
    : > "$STATE/keys/$digest.confirmed"
  fi
  sync
}

RECOVERY='' INPUT_PAIR='' HEADER='' SEALED=0
open_index() {
  local digest index expected actual candidate
  digest="$(sed -n 's/^.*"key":"\([0-9a-f]*\)"}$/\1/p' "$SOURCE/backup.json")"
  [[ "$digest" =~ ^[0-9a-f]{64}$ ]] || die 'damaged backup index'
  candidate="$RECOVERY"
  if [[ -z "$candidate" ]]; then
    if [[ -f "$STATE/keys/$digest" ]]; then
      candidate="$STATE/keys/$digest"
    else
      current_pair 0
      candidate="$PAIR"
    fi
    if ! valid_pair "$candidate" || [[ "$(key_digest "$candidate")" != "$digest" ]]; then
      [[ -t 0 ]] || die 'this backup needs its recovery file. Add --key-file FILE.'
      read -r -p 'Path to the recovery file saved when you set up backups: ' RECOVERY
    fi
  fi
  if [[ -n "$RECOVERY" ]]; then
    case "$RECOVERY" in '~/'*) RECOVERY="$HOME/${RECOVERY:2}" ;; esac
    [[ -f "$RECOVERY" && -r "$RECOVERY" ]] || die 'cannot read the recovery file. Check its path.'
    clear_pair
    PAIR="$(mktemp "$STATE/.current-recovery.$$.XXXXXXXX")"
    awk '{ sub(/\r$/, ""); if (NR <= 5) print; else if (NF) exit 1 }' < "$RECOVERY" > "$PAIR" || die 'invalid recovery file format'
    candidate="$PAIR"
  fi
  valid_pair "$candidate" || die 'invalid recovery file format. Use the complete file from Settings.'
  [[ "$(key_digest "$candidate")" == "$digest" ]] || die 'this recovery file does not match the backup. Nothing changed.'
  INPUT_PAIR="$candidate"
  find_crypt
  index="$(crypt_stream decrypt "$candidate" < "$SOURCE/manifest.age")" || die 'could not open the backup manifest'
  HEADER="${index%%$'\n'*}"
  expected="${index#*$'\n'}"
  actual="$(cd "$SOURCE" && hash_files -- backup.json *.age | grep -v '  manifest.age$')" || die 'could not check the backup'
  [[ "$HEADER" == '{"schema":"bawthub.backup/v2",'* && "$actual" == "$expected" ]] || die 'the backup is damaged or files have been replaced'
}

source_stream() {
  if (( SEALED )); then
    crypt_stream decrypt "$INPUT_PAIR" < "$SOURCE/$1.age"
  else
    cat "$SOURCE/$1"
  fi
}

verify_folder() { # sets SOURCE
  local file
  [[ -d "$1" ]] || die "there is no backup folder $1"
  SOURCE="$(cd "$1" && pwd -P)"
  [[ -f "$SOURCE/backup.json" ]] || die "$SOURCE isn't a whole backup: backup.json is missing"
  if [[ -f "$SOURCE/manifest.age" ]] || grep -q 'bawthub.backup/v2' "$SOURCE/backup.json"; then
    SEALED=1
    open_index
    for file in "$SOURCE"/*.age; do
      [[ -f "$file" && ! -L "$file" ]] || die 'not a regular backup file'
      crypt_stream decrypt "$INPUT_PAIR" < "$file" >/dev/null || die 'damaged encrypted backup'
    done
    return
  fi
  [[ -z "$RECOVERY" ]] || die 'this backup is not encrypted. For an older backup you trust, leave out --key-file.'
  HEADER="$(cat "$SOURCE/backup.json")"
  for file in backup.json SHA256SUMS app.dump frontend.dump llm-bawt-secret-key; do
    [[ -f "$SOURCE/$file" ]] || die "$SOURCE isn't a whole backup: $file is missing"
  done
  grep -q "^{\"schema\":\"$SCHEMA\"," "$SOURCE/backup.json" || die "$SOURCE wasn't made by this kind of backup"
  say "Checking the files in $SOURCE"
  ( cd "$SOURCE" && hash_files -c SHA256SUMS >/dev/null 2>&1 ) || die "$SOURCE is damaged: its files don't match their checksums"
  # A listed volume without its file would restore as nothing.
  for file in $(source_volumes); do
    [[ -f "$SOURCE/volume-$file.tar.gz" ]] || die "$SOURCE isn't a whole backup: volume-$file.tar.gz is missing"
  done
  grep -Eq "$KEY_RE" "$SOURCE/llm-bawt-secret-key" || die "the key in $SOURCE isn't valid"
}
source_volumes() { # those the backup lists, of the ones this release knows
  local volume
  for volume in $VOLUMES; do
    if grep -q "\"volumes\":\[[^]]*\"$volume\"" <<< "$HEADER"; then printf '%s\n' "$volume"; fi
  done
}
SIDE=""
load_dumps() { # each dump into its own new database beside the live ones
  local which tables
  SIDE="$(date +%s)_$$"
  for which in app frontend; do
    say "Reading the $which database back"
    pg createdb -U "$DB_USER" "restore_${which}_$SIDE" </dev/null || die "could not make a database to restore into"
    source_stream "$which.dump" | { pg pg_restore -U "$DB_USER" --exit-on-error -d "restore_${which}_$SIDE" && cat >/dev/null; } || die "the $which database in $SOURCE can't be restored"
    tables="$(pg psql -U "$DB_USER" -d "restore_${which}_$SIDE" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'" </dev/null)"
    [[ "$tables" =~ ^[1-9][0-9]*$ ]] || die "the $which database in $SOURCE is empty"
  done
}
drop_side() {
  [[ -n "$SIDE" ]] || return 0
  local which
  for which in app frontend; do pg dropdb -U "$DB_USER" --if-exists --force "restore_${which}_$SIDE" </dev/null >/dev/null 2>&1 || true; done
  SIDE=""
}
cmd_check() {
  need_local_database
  local folder="${1:-$(backups_in "$FOLDER" | head -n 1)}"
  [[ -n "$folder" ]] || die "there is no backup in $FOLDER yet"
  find_postgres
  trap clear_pair EXIT
  verify_folder "$folder"
  trap 'drop_side; clear_pair' EXIT
  load_dumps
  drop_side
  clear_pair
  trap - EXIT
  say "This backup can be read back."
}

older_version() { # A is an older x.y.z than B; unknown versions are not
  [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+ && "$2" =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]] || return 1
  printf '%s\n%s\n' "$1" "$2" | awk -F'[.-]' 'NR == 1 { a = $1; b = $2; c = $3; next }
    { exit !(a + 0 < $1 + 0 || (a + 0 == $1 + 0 && (b + 0 < $2 + 0 || (b + 0 == $2 + 0 && c + 0 < $3 + 0)))) }'
}
cmd_restore() {
  local folder="" yes=0 safety=1 pid tail_pid backup_version installed
  need_local_database
  while (( $# )); do
    case "$1" in
      --yes) yes=1 ;; --skip-safety-copy) safety=0 ;;
      --key-file) shift; RECOVERY="${1:?supply a recovery file path}" ;;
      -*) die "unknown option: $1 (see bh backup --help)" ;;
      *) [[ -z "$folder" ]] || die "restore takes one folder"; folder="$1" ;;
    esac
    shift
  done
  [[ -n "$folder" ]] || die "name the backup folder to put back. bh backup list shows the ones here"
  if grep -Eq '^[[:space:]]*(export[[:space:]]+)?LLM_BAWT_SECRET_KEY=' "$MANIFEST"; then
    die "$MANIFEST sets LLM_BAWT_SECRET_KEY itself. Remove that line (the key is also in $KEY_FILE), then run this again."
  fi
  find_postgres -a
  trap clear_pair EXIT
  verify_folder "$folder"
  backup_version="$(sed -n 's/.*"version":"\([^"]*\)".*/\1/p' <<< "$HEADER")"
  installed="$(installed_version)"
  if older_version "$installed" "$backup_version"; then
    die "this backup is from BawtHub $backup_version, and $installed is installed. Run bh update first, then restore."
  fi
  if (( ! yes )); then
    [[ -t 0 ]] || die "restoring replaces everything in BawtHub with the backup. Add --yes to go ahead."
    printf 'Everything in BawtHub (%s) goes back to %s.\nAnything newer is lost, and BawtHub stops for a few minutes. Type yes to go ahead: ' "$TENANT" "$(basename "$SOURCE")"
    read -r yes; [[ "$yes" == yes ]] || die "nothing was changed"
  fi
  # A bot running this over SSH is stopped by it, and its connection goes too.
  # So the work runs on its own, and this only follows its log.
  LOG="$STATE/restore.log"
  : > "$LOG"
  rm -f -- "$STATE/restore-rc"
  say "Restoring. This goes on if the connection drops; the log is $LOG"
  if (( SEALED )); then retain_pair "$INPUT_PAIR" "${RECOVERY:+supplied}"; fi
  nohup bash "$SELF" _restore "$SOURCE" "$safety" "$SEALED" >> "$LOG" 2>&1 </dev/null &
  pid=$!
  tail -n +1 -f "$LOG" & tail_pid=$!
  wait "$pid" || true
  sleep 1; kill "$tail_pid" 2>/dev/null || true
  [[ "$(state_value restore-rc)" == 0 ]] || exit 1
}

# Until the databases are swapped, everything restored sits beside the live
# data, so any failure leaves BawtHub as it was. From just before the swap until
# the key and files are in place too, $HALF exists. While it does, nothing may
# start BawtHub (bh start and bootstrap.sh look for it) or back it up.
STOPPED="" WAS_HALF=0
half_help() {
  local safety
  safety="$(sed -n 's/^SAFETY=//p' "$HALF" 2>/dev/null || true)"
  printf 'Run it again: bh backup restore %q --yes%s' "$(sed -n 's/^SOURCE=//p' "$HALF" 2>/dev/null)" "${safety:+ (how things were before is in $safety)}"
}
undo_restore() {
  local volume
  RESTORE_UNDO=0
  # Whether the swap happened can't be told from how its command ended: that
  # can be cut off after the database did it. Removing one of the two new
  # databases settles it. If that works, the swap didn't happen and now can't.
  if (( WAS_HALF )) || { [[ -f "$HALF" ]] && ! pg dropdb -U "$DB_USER" --force "restore_app_$SIDE" </dev/null >/dev/null 2>&1; }; then
    say "BawtHub is only partly restored, so it stays stopped. Fix the cause (often a full disk). $(half_help)"
    drop_side
    return
  fi
  rm -f -- "$HALF"
  say "Nothing was changed. Starting BawtHub again."
  drop_side
  for volume in $(source_volumes); do in_volume "$volume" rw rm -rf /data/.bawthub-restore </dev/null || true; done
  # shellcheck disable=SC2086 # container ids
  [[ -z "$STOPPED" ]] || docker start $STOPPED >/dev/null || say "BawtHub did not start. Run: bh start"
}
restore_worker() { # SOURCE SAFETY
  local safety="$2" volume which live renames="" sides="" side rc=0
  trap 'printf "%s" "$?" > "$STATE/restore-rc"' EXIT
  take_lock
  trap 'rc=$?; cleanup; printf "%s" "$rc" > "$STATE/restore-rc"' EXIT
  find_postgres -a
  SOURCE="$1"
  if [[ "$3" == 1 ]]; then
    SEALED=1
    open_index
  else
    HEADER="$(cat "$SOURCE/backup.json")"
  fi
  wait_for_update
  if [[ -f "$HALF" ]]; then
    # What is here now is a mix, not worth a copy. The first try saved one.
    WAS_HALF=1 safety=0
    SAFETY_COPY="$(sed -n 's/^SAFETY=//p' "$HALF")"
    sides="$(sed -n 's/^SIDES=//p' "$HALF")"
    say "Finishing a restore that was cut off"
  fi
  if (( safety )); then
    say "First, a copy of how things are now"
    [[ -n "$(container postgres)" ]] || docker start "$PG" >/dev/null || die "the database did not start"
    wait_postgres
    make_backup "$FOLDER/before-restore"
    SAFETY_COPY="$FOLDER/before-restore/$NAME"
    say "Saved in $SAFETY_COPY"
  fi

  STOPPED="$(docker ps -q --filter "label=com.docker.compose.project=$TENANT")"
  RESTORE_UNDO=1
  say "Stopping BawtHub"
  # shellcheck disable=SC2086 # container ids
  [[ -z "$STOPPED" ]] || docker stop $STOPPED >/dev/null || die "BawtHub did not stop"
  docker start "$PG" >/dev/null || die "the database did not start"
  wait_postgres
  load_dumps
  for volume in $(source_volumes); do
    volume_exists "$volume" || die "this installation has no $volume yet. Start BawtHub once with bh start, then restore"
    say "Reading $volume back"
    source_stream "volume-$volume.tar.gz" | in_volume "$volume" rw sh -c 'rm -rf /data/.bawthub-restore && mkdir /data/.bawthub-restore && tar --numeric-owner -C /data/.bawthub-restore -xpzf - && cat >/dev/null' || die "could not restore $volume (is the disk full?)"
  done

  # From here on it is the backup that counts. All four renames are one step.
  for which in app frontend; do
    live="$DB_APP"; [[ "$which" == app ]] || live="$DB_FRONTEND"
    if [[ "$(sql -c "SELECT count(*) FROM pg_database WHERE datname = '$live'" </dev/null)" == 1 ]]; then
      renames+="ALTER DATABASE \"$live\" RENAME TO \"replaced_${which}_$SIDE\"; "
    fi
    renames+="ALTER DATABASE \"restore_${which}_$SIDE\" RENAME TO \"$live\"; "
  done
  say "Switching to the backup"
  # SIDES names the databases that are this restore's to remove at the end.
  sides="$sides $SIDE"
  printf 'SOURCE=%s\nSAFETY=%s\nSIDES=%s\n' "$SOURCE" "${SAFETY_COPY:-}" "$sides" > "$HALF.tmp" && mv -f "$HALF.tmp" "$HALF" || die "could not write in $STATE"
  sync
  sql -c "BEGIN; $renames COMMIT;" </dev/null || die "could not switch the databases"
  put_key || die "could not put back the key"
  for volume in $(source_volumes); do
    in_volume "$volume" rw sh -c 'cd /data && find . -mindepth 1 -maxdepth 1 ! -name .bawthub-restore -exec rm -rf {} + \
      && find .bawthub-restore -mindepth 1 -maxdepth 1 -exec mv -t . {} + \
      && chown --reference=.bawthub-restore . && chmod --reference=.bawthub-restore . && rmdir .bawthub-restore' </dev/null \
      || die "could not put back $volume"
  done
  sync
  rm -f -- "$HALF"
  RESTORE_UNDO=0 SIDE=""
  for side in $sides; do
    for which in replaced_app replaced_frontend; do
      pg dropdb -U "$DB_USER" --if-exists --force "${which}_$side" </dev/null || say "Left behind: the old database ${which}_$side"
    done
  done

  say "Starting BawtHub"
  BAWTHUB_DIR="$DIR" TENANT_ENV="$MANIFEST" BAWTHUB_NONINTERACTIVE=1 bash "$DIR/deploy/install.sh" install </dev/null \
    || die "the backup is back, but BawtHub did not start. Run bh update, or bash $DIR/deploy/install.sh install, to try again."
  say "BawtHub is back to $(basename "$SOURCE")."
  say 'At a new address, sign in with your password. This installation keeps its own port and HTTPS name.'
  if (( SEALED )); then
    if [[ -f "$INPUT_PAIR.confirmed" ]]; then
      say 'Keep the recovery file for the restored backup. It now opens future backups too.'
    else
      say 'This recovery file is only on this computer. Download it in Settings and confirm you saved it.'
    fi
  fi
  [[ -z "${SAFETY_COPY:-}" ]] || say 'The recovery file for the safety copy is on this computer in the backup state directory, under keys.'
  [[ -z "${SAFETY_COPY:-}" ]] || say "How it was before is in $SAFETY_COPY. Delete that once you're happy."
}
wait_postgres() {
  local tries=0
  until pg pg_isready -q -h 127.0.0.1 -U "$DB_USER" </dev/null; do
    (( tries++ < 300 )) || die "the database did not start"
    sleep 1
  done
}
put_key() { # the key file, and the app's own copy, which must match it
  if (( SEALED )); then
    valid_pair "$INPUT_PAIR" || return 1
    sed -n '4p' "$INPUT_PAIR" > "$KEY_FILE.tmp" || return 1
    sed -n '5p' "$INPUT_PAIR" | in_volume app-config rw sh -ec '
      umask 077
      tmp=$(mktemp /data/.key.XXXXXXXX)
      cat > "$tmp"
      chown --reference=/data "$tmp"
      mv -f "$tmp" /data/backup.key' || return 1
    if [[ -f "$INPUT_PAIR.confirmed" ]]; then
      mark_saved "$INPUT_PAIR" || return 1
      : > "$STATE/encryption-required" || return 1
    else
      # A never-confirmed install continues its legacy schedule. Once encrypted,
      # key_saved refuses to downgrade and asks for a fresh confirmation.
      in_volume app-config rw rm -f /data/backup-key-saved </dev/null || return 1
    fi
  else
    cp "$SOURCE/llm-bawt-secret-key" "$KEY_FILE.tmp" || return 1
    in_volume app-config rw rm -f /data/backup-key-saved </dev/null || return 1
    say 'This older backup replaced your login key. Download a new recovery file in Settings.'
  fi
  chmod 600 "$KEY_FILE.tmp" && mv -f "$KEY_FILE.tmp" "$KEY_FILE" || return 1
  ! volume_exists app-config || in_volume app-config rw sh -c '[ ! -f /data/secret.key ] || cat > /data/secret.key' < "$KEY_FILE"
}

main() {
  local cmd="${1:-}"
  case "$cmd" in ''|help|-h|--help) usage; return 0 ;; esac
  shift
  load_install
  case "$cmd" in
    key) cmd_key "$@" ;;
    on) cmd_on "$@" ;;
    off|run|list) (( $# == 0 )) || die "$cmd takes no options"
      case "$cmd" in off) cmd_off ;; run) run_backup ;; list) cmd_list ;; esac ;;
    status) [[ $# == 0 || "$*" == --json ]] || die "usage: bh backup status [--json]"; cmd_status "$@" ;;
    check) (( $# <= 1 )) || die "check takes one folder"; cmd_check "$@" ;;
    restore) cmd_restore "$@" ;;
    _nightly) log_run ;;
    _schedule) (( ! ENABLED )) || schedule; publish_status ;;
    _restore) restore_worker "$@" ;;
    *) usage >&2; die "unknown command: $cmd" ;;
  esac
}
main "$@"; exit
