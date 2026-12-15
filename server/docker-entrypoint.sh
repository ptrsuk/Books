#!/bin/sh
# Drop from root to PUID:PGID so files in /config are owned by the right
# user on the host. If the container is started as a non-root user already
# (docker run --user), just run as that user.
set -e

# The database holds password hashes and reading history: files the server
# creates are for its own user only.
umask 077

if [ "$(id -u)" = "0" ]; then
    PUID="${PUID:-1000}"
    PGID="${PGID:-1000}"
    mkdir -p "$CONFIG_DIR"
    chown -R "$PUID:$PGID" "$CONFIG_DIR"
    chmod -R go-rwx "$CONFIG_DIR"
    exec setpriv --reuid "$PUID" --regid "$PGID" --clear-groups "$@"
fi

exec "$@"
