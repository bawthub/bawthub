# Sourced by managed-name.sh; install.sh runs standalone and carries the same function.
# TASK-3220: a hash of the OS machine id, so a reinstall on this computer can
# take its name back. Never the raw id, a serial, MAC address or hostname.
device_id() {
  local raw='' reg
  case "$(uname -s)" in
    Linux)
      if grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; then
        # TASK-4890: erasing BawtHub erases its WSL system and that system's id,
        # so ask Windows for its own. If Windows doesn't answer, send none: the
        # name service then keeps the one it has. Windows programs go through
        # WSL's own /init, on the channel every process here can use: running
        # one directly needs a kernel handler that some PCs don't have.
        for reg in /mnt/*/Windows/System32/reg.exe; do
          raw="$(WSL_INTEROP=/run/WSL/1_interop timeout 10 /init "$reg" "$reg" query 'HKLM\SOFTWARE\Microsoft\Cryptography' /v MachineGuid /reg:64 < /dev/null 2>/dev/null |
            tr -d '\r' | awk '$1 == "MachineGuid" { print tolower($3); exit }')" || raw=
          [[ ! "$raw" =~ ^[0-9a-f-]{36}$ ]] || break
          raw=
        done
      else
        raw="$(cat /etc/machine-id 2>/dev/null || cat /var/lib/dbus/machine-id 2>/dev/null)" || raw=
      fi ;;
    Darwin) raw="$(/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | awk -F'"' '/IOPlatformUUID/ { print $4; exit }')" || raw= ;;
  esac
  [[ -n "$raw" ]] || return 0
  printf 'bawthub-device:v1:%s' "$raw" | openssl dgst -sha256 | awk '{ print $NF }'
}
