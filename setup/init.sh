#!/bin/sh
# Runs at every start, as root and without a network: gives each part only the secrets it needs.
set -eu
give() { # part, owner, secrets...
  part=$1 owner=$2
  shift 2
  for s in "$@"; do install -m 400 "/from/$s" "/to/${part:?}/$s"; done
  chown -R "$owner" "/to/${part:?}"
  chmod 500 "/to/${part:?}"
}
give db 999:999 db_engram_owner backup_key
give web 1000:1000 db_engram_web db_engram_directory db_engram_intake master_key scim_token
give worker 1000:1000 db_engram_web db_engram_directory db_engram_orchestrator db_engram_intake master_key scim_token
give manage 1000:1000 db_engram_owner db_engram_web db_engram_directory db_engram_orchestrator db_engram_intake master_key
chown 999:999 /backup /socket
chown 1000:999 /keys
chmod 700 /backup
chmod 2750 /keys
# Earlier versions saved keys that the backup could not read.
find /keys -type f -exec chmod 640 {} +
