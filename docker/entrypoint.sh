#!/bin/sh
# StreamForge container entrypoint.
#
# Started as root (the image default), it makes sure PUID:PGID can write to
# the data folder and then runs StreamForge as that user, never as root. The
# default, 1000:1000, is the image's own "node" user. On Unraid use 99:100
# (nobody:users), the owner of everything under /mnt/user/appdata, so the
# settings database belongs to the same user as other apps' files and a
# shared Kometa folder works both ways.
#
# Started as another user (compose `user:`, docker run --user), it changes
# nothing and runs StreamForge as that user.
set -eu

DATA="${DATA_DIR:-/data}"

if [ "$(id -u)" != "0" ]; then
  exec "$@"
fi

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
case "$PUID$PGID" in
  *[!0-9]*)
    echo "[entrypoint] PUID and PGID must be numbers (got PUID=$PUID PGID=$PGID)." >&2
    exit 1
    ;;
esac
if [ "$PUID" = "0" ]; then
  echo "[entrypoint] Refusing to run StreamForge as root: set PUID to another user (99 on Unraid)." >&2
  exit 1
fi

# Groups: PGID, plus the groups that own the GPU device nodes, so hardware
# transcoding stats can read /dev/dri whichever group the host gives it.
groups="$PGID"
for dev in /dev/dri/* /dev/nvidia*; do
  [ -e "$dev" ] || continue
  gid="$(stat -c %g "$dev")"
  [ "$gid" = "0" ] && continue
  case ",$groups," in *",$gid,"*) ;; *) groups="$groups,$gid" ;; esac
done

if ! err="$(setpriv --reuid="$PUID" --regid="$PGID" --groups="$groups" true 2>&1)"; then
  echo "[entrypoint] Can't switch to user $PUID:$PGID: $err" >&2
  echo "[entrypoint] The container needs the SETUID and SETGID capabilities for that. If you drop them, run it as a user instead (compose user: \"$PUID:$PGID\")." >&2
  exit 1
fi

# blocked: the first thing in the data folder PUID:PGID can't read or write,
# or "$DATA" when it can't look inside (find exits non-zero then).
blocked() {
  setpriv --reuid="$PUID" --regid="$PGID" --groups="$groups" \
    find "$DATA" \( ! -readable -o ! -writable \) -print -quit 2>/dev/null || echo "$DATA"
}

# Hand the data folder to PUID:PGID only when PUID can't already use all of
# it: a fresh bind mount is created root-owned, one made by a previous PUID is
# owner-only, and `docker exec` leaves root-owned files. A folder that already
# works is left as it is, so owners on the host don't change behind anyone's
# back. Root only touches entries PUID doesn't own, and never follows a
# symlink, crosses into another mount or changes a hard-linked file (which
# could be a link to a file outside the folder).
mkdir -p "$DATA"
if [ -n "$(blocked)" ]; then
  echo "[entrypoint] $PUID:$PGID can't write to $DATA; giving it to $PUID:$PGID"
  fresh=""
  [ "$(stat -c %u "$DATA")" = "$PUID" ] || fresh=1
  find "$DATA" -xdev ! -type l \( -type d -o -links 1 \) \( ! -user "$PUID" -o ! -group "$PGID" \) \
    -exec chown -h "$PUID:$PGID" {} + || true
  # Owner-only, like StreamForge makes it itself: it holds every API key.
  [ -z "$fresh" ] || chmod 700 "$DATA" 2>/dev/null || true
  still="$(blocked)"
  if [ -n "$still" ]; then
    echo "[entrypoint] $PUID:$PGID still can't write to $still; StreamForge may not be able to save settings." >&2
  fi
fi

# HOME stays /root otherwise, which PUID can't write to.
HOME="$(getent passwd "$PUID" | cut -d: -f6)"
[ -n "$HOME" ] && [ "$HOME" != "/nonexistent" ] || HOME=/tmp
export HOME

# No --no-new-privs: intel_gpu_top gets CAP_PERFMON from a file capability.
exec setpriv --reuid="$PUID" --regid="$PGID" --groups="$groups" "$@"
