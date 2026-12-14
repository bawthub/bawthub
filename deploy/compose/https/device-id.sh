# Sourced by managed-name.sh and install.sh.
# TASK-3220: a hash of the OS machine id, so a reinstall on this computer can
# take its name back. Never the raw id, a serial, MAC address or hostname.
device_id() {
  local raw=''
  case "$(uname -s)" in
    Linux) raw="$(cat /etc/machine-id 2>/dev/null || cat /var/lib/dbus/machine-id 2>/dev/null)" || raw= ;;
    Darwin) raw="$(/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | awk -F'"' '/IOPlatformUUID/ { print $4; exit }')" || raw= ;;
  esac
  [[ -n "$raw" ]] || return 0
  printf 'bawthub-device:v1:%s' "$raw" | openssl dgst -sha256 | awk '{ print $NF }'
}
