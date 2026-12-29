#!/bin/sh
# Restarts fseventsd, the macOS file-change service, when a macOS fault makes its memory grow without end.
#
# launchd runs this as root every five minutes. A run that finds the service at or over the limit stays and reads it
# twice more, five minutes apart. Three such readings in a row restart it, at most once every three hours. Nothing else
# is ever stopped.
#
# Every Harness session runs as an ordinary user who must not be able to steer a root job. So it reads only files in
# its own folder, which only root can change, uses full paths, and asks launchd which process is the service, so a
# program that merely has the same name is never measured or stopped.
#
#   sudo /bin/sh fseventsd-restart.sh --install [GB] | --limit GB | --uninstall
set -u
export LC_ALL=C

LABEL=com.harness.fseventsd-restart
FOLDER="/Library/Application Support/$LABEL"
PLIST="/Library/LaunchDaemons/$LABEL.plist"
SCRIPT="$FOLDER/fseventsd-restart.sh"
LIMIT="$FOLDER/limit-gb"
ATTEMPTED="$FOLDER/last-attempt"      # time
RESTARTED="$FOLDER/last-restart"      # time and size in GB; the freeze guard reads this to tell James
LOG="$FOLDER/log.txt"

DEFAULT_LIMIT_GB=8
READINGS_NEEDED=3
CHECK_SECONDS=300
MIN_RESTART_GAP_SECONDS=10800
LOG_LIMIT_BYTES=262144

log() {
  if [ -f "$LOG" ] && [ "$(/usr/bin/wc -c < "$LOG")" -gt "$LOG_LIMIT_BYTES" ]; then /bin/mv -f "$LOG" "$LOG.1"; fi
  echo "$(/bin/date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"
}

is_number() { echo "$1" | /usr/bin/grep -Eqx '[0-9]+(\.[0-9]+)?'; }

service_pid() { /bin/launchctl print system/com.apple.fseventsd | /usr/bin/awk '$1 == "pid" { print $3; exit }'; }

# Size in GB, compressed memory included. Prints nothing when top gives no answer.
size_gb() {
  /usr/bin/top -l 1 -pid "$1" -stats pid,mem | /usr/bin/awk -v pid="$1" '
    $1 == pid && match($2, /^[0-9.]+[BKMGT]/) {
      unit = substr($2, RLENGTH, 1)
      gb = substr($2, 1, RLENGTH - 1)
      if (unit == "B") gb /= 1024 * 1024 * 1024
      if (unit == "K") gb /= 1024 * 1024
      if (unit == "M") gb /= 1024
      if (unit == "T") gb *= 1024
      printf "%.2f\n", gb
      exit
    }'
}

check() {
  pid=$(service_pid)
  if [ -z "$pid" ]; then log "Check failed: the service is not running"; return 1; fi
  readings=0
  while [ "$readings" -lt "$READINGS_NEEDED" ]; do
    if [ "$readings" -gt 0 ]; then
      /bin/sleep "$CHECK_SECONDS"
      if [ "$(service_pid)" != "$pid" ]; then return 0; fi
    fi
    limit=$(/bin/cat "$LIMIT")
    if ! is_number "$limit"; then log "Check failed: the limit is not a number"; return 1; fi
    size=$(size_gb "$pid")
    if [ -z "$size" ]; then
      log "Check failed: could not read the size"
      if [ "$readings" -eq 0 ]; then return 1; fi
      continue
    fi
    if /usr/bin/awk -v size="$size" -v limit="$limit" 'BEGIN { exit !(size < limit) }'; then return 0; fi
    readings=$((readings + 1))
    log "$size GB, limit $limit GB, reading $readings in a row"
  done

  now=$(/bin/date +%s)
  # A full disk can leave this file empty, which must not block restarts for good.
  last_try=$(/bin/cat "$ATTEMPTED" 2>/dev/null)
  is_number "$last_try" || last_try=0
  since=$((now - last_try))
  if [ "$since" -ge 0 ] && [ "$since" -lt "$MIN_RESTART_GAP_SECONDS" ]; then
    log "Not restarted: the last try was $((since / 60)) minutes ago"
    return 0
  fi
  restart "$pid" "$size" "$now"
}

restart() {
  echo "$3" > "$ATTEMPTED"
  /bin/kill "$1"
  tries=0
  while [ "$tries" -lt 60 ]; do
    /bin/sleep 1
    new_pid=$(service_pid)
    if [ -n "$new_pid" ] && [ "$new_pid" != "$1" ]; then
      echo "$3 $2" > "$RESTARTED"
      log "Restarted at $2 GB (process $1, now $new_pid)"
      return 0
    fi
    tries=$((tries + 1))
  done
  log "Restart failed: no new process within a minute"
  return 1
}

# For the commands an administrator types: also makes any failed step end them, so they never report a false success.
need_root() {
  if [ "$(/usr/bin/id -u)" != 0 ]; then echo "Run this with sudo from an administrator account." >&2; exit 1; fi
  set -e
}

set_limit() {
  if ! is_number "$1" || ! /usr/bin/awk -v gb="$1" 'BEGIN { exit !(gb >= 1 && gb <= 32) }'; then
    echo "The limit must be a number of GB from 1 to 32." >&2
    exit 1
  fi
  # Moved into place whole: a full disk would otherwise leave an empty limit, and the service would never be restarted.
  echo "$1" > "$LIMIT.new"
  /bin/mv -f "$LIMIT.new" "$LIMIT"
  echo "The service will be restarted at $1 GB."
}

install() {
  /usr/bin/install -d -o root -g wheel -m 755 "$FOLDER"
  if [ $# -gt 0 ]; then
    set_limit "$1"
  elif ! is_number "$(/bin/cat "$LIMIT" 2>/dev/null)"; then
    set_limit "$DEFAULT_LIMIT_GB"
  fi
  /usr/bin/install -o root -g wheel -m 755 "$0" "$SCRIPT"
  /bin/cat > "$PLIST" <<PLIST_END
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$SCRIPT</string></array>
  <key>StartInterval</key><integer>$CHECK_SECONDS</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST_END
  /bin/launchctl bootout "system/$LABEL" 2>/dev/null || true
  # bootout returns before launchd has finished removing the old copy
  tries=0
  until /bin/launchctl bootstrap system "$PLIST" 2>/dev/null; do
    tries=$((tries + 1))
    if [ "$tries" -ge 5 ]; then echo "launchd did not accept the job." >&2; exit 1; fi
    /bin/sleep 1
  done
  echo "Installed. It checks every five minutes. Log: $LOG"
}

uninstall() {
  /bin/launchctl bootout "system/$LABEL" 2>/dev/null || true
  /bin/rm -f "$PLIST"
  /bin/rm -rf "$FOLDER"
  echo "Removed."
}

umask 022
case "${1-}" in
  '') check ;;
  --install) need_root; shift; install "$@" ;;
  --limit) need_root; set_limit "${2-}" ;;
  --uninstall) need_root; uninstall ;;
  *) echo "Use --install [GB], --limit GB or --uninstall." >&2; exit 1 ;;
esac
