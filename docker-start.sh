#!/bin/sh
# Hosts attach storage owned by root. Hand it to the "node" user, then drop root for good.
set -e
if [ "$(id -u)" = 0 ]; then
  mkdir -p /data
  chown -R node:node /data
  exec setpriv --reuid=node --regid=node --init-groups --no-new-privs "$@"
fi
exec "$@"
