#!/bin/bash
# PostgreSQL calls this for every piece of its log: archive-push while it runs, archive-get while it restores.
# pgBackRest only accepts a command with its own name in it, hence the name of this file.
PGBACKREST_REPO1_CIPHER_PASS="$(cat /run/engram/secrets/backup_key)"
export PGBACKREST_REPO1_CIPHER_PASS
if [ "$1" = archive-push ] && [ ! -d /backup/database/archive/engram ]; then
  pgbackrest --stanza=engram stanza-create >/dev/null 2>&1 || exit 1
fi
exec pgbackrest --stanza=engram "$@"
