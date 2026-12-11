#!/bin/sh
# StreamForge container entrypoint.
#
# Started as root (the image default), it makes sure PUID:PGID can write to
# the data folder and then runs StreamForge as that user, never as root. The
# default, 1000:1000, is the image's own "node" user. On Unraid use 99:100
# (nobody:users), the owner of everything under /mnt/user/appdata, so the
# settings database and a shared Kometa folder stay readable from the host.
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

if ! setpriv --reuid="$PUID" --regid="$PGID" --groups="$groups" true 2>/dev/null; then
  echo "[entrypoint] Can't switch to user $PUID:$PGID: the container lacks the SETUID/SETGID capabilities." >&2
  echo "[entrypoint] If you drop capabilities, run the container as a user instead (compose user: \"$PUID:$PGID\")." >&2
  exit 1
fi

# Hand the data folder to PUID:PGID only when PUID can't already read and
# write all of it: a fresh bind mount is created root-owned, and one made by a
# previous PUID is owner-only. A folder that already works is left as it is,
# so the owner of files on the host doesn't change behind anyone's back.
# (find exits non-zero when it can't enter a directory.)
mkdir -p "$DATA"
if ! blocked="$(setpriv --reuid="$PUID" --regid="$PGID" --groups="$groups" \
      find "$DATA" \( ! -readable -o ! -writable \) -print -quit 2>/dev/null)" || [ -n "$blocked" ]; then
  echo "[entrypoint] $PUID:$PGID can't write to $DATA; giving it to $PUID:$PGID"
  if chown -R "$PUID:$PGID" "$DATA"; then
    chmod 700 "$DATA" 2>/dev/null || true
  else
    echo "[entrypoint] Couldn't change the owner of $DATA; StreamForge may not be able to save settings." >&2
  fi
fi

# HOME stays /root otherwise, which PUID can't write to.
HOME="$(getent passwd "$PUID" | cut -d: -f6)"
[ -n "$HOME" ] && [ "$HOME" != "/nonexistent" ] || HOME=/tmp
export HOME

# No --no-new-privs: intel_gpu_top gets CAP_PERFMON from a file capability.
exec setpriv --reuid="$PUID" --regid="$PGID" --groups="$groups" "$@"
