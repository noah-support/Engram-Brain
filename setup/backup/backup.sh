#!/bin/bash
# Makes the backups and proves that they can be restored.
# Use: backup.sh loop | now | check | restore [time]
set -euo pipefail
PGBACKREST_REPO1_CIPHER_PASS="$(cat /run/engram/secrets/backup_key)"
export PGBACKREST_REPO1_CIPHER_PASS
get='restore_command=/usr/local/bin/pgbackrest-with-key.sh archive-get %f "%p"'
q() { psql -h "${2:-/var/run/postgresql}" -p "${3:-5432}" -U engram_owner -d engram -v ON_ERROR_STOP=1 -Atqc "$1"; }
stamp() { q "insert into brainstem.heartbeat values ('$1', now(), '') on conflict (name) do update set at = now()"; }

now() {
  pgbackrest --stanza=engram stanza-create
  pgbackrest --stanza=engram --type=full backup
  # The keys of the connected apps. They are encrypted with the master key, which is not in the backup.
  mkdir -p /backup/keys
  tar -C /keys -czf /backup/keys/new.tgz .
  mv /backup/keys/new.tgz "/backup/keys/keys-$(date -u +%Y%m%d-%H%M%S).tgz"
  find /backup/keys -name 'keys-*.tgz' -mtime +14 -delete
  stamp backup
  echo "Backup made."
}

stop_copy() { pg_ctl -D /tmp/restore-check -m immediate stop >/dev/null 2>&1 || true; rm -rf /tmp/restore-check; }

# Restores the last backup next to the real database and compares both.
check() {
  stop_copy
  mkdir -m 700 /tmp/restore-check
  trap stop_copy EXIT
  local lines restored problems
  lines=$(q "select count(*) from barrier.audit_log")
  # Wait until everything up to now is in the backup.
  local file; file=$(q "select pg_walfile_name(pg_switch_wal())")
  for _ in $(seq 60); do [ "$(q "select coalesce(last_archived_wal, '') >= '$file' from pg_stat_archiver")" = t ] && break; sleep 1; done
  pgbackrest --stanza=engram --pg1-path=/tmp/restore-check --archive-mode=off restore
  # max_connections may not be lower than in the original.
  pg_ctl -D /tmp/restore-check -w -t 600 -l /tmp/restore-check/check.log \
    -o "-p 5499 -k /tmp -c shared_preload_libraries=pg_textsearch -c listen_addresses='' -c max_connections=$(q 'show max_connections')" \
    start >/dev/null || { tail -20 /tmp/restore-check/check.log >&2; exit 1; }
  for _ in $(seq 300); do [ "$(q 'select pg_is_in_recovery()' /tmp 5499)" = f ] && break; sleep 1; done
  restored=$(q "select count(*) from barrier.audit_log" /tmp 5499)
  problems=$(q "select count(*) from barrier.audit_check()" /tmp 5499)
  if [ "$restored" -lt "$lines" ] || [ "$problems" != 0 ]; then
    echo "The restored copy is not complete: $restored of $lines lines, $problems problems." >&2
    exit 1
  fi
  stamp restore_check
  echo "The backup can be restored: $restored of $lines audit lines, no problems."
}

fresh() { [ "$(q "select count(*) from brainstem.heartbeat where name = '$1' and at > now() - interval '$2'")" = 1 ]; }

case "${1:-loop}" in
  now) now ;;
  check) check ;;
  restore)
    # Only while the database is stopped. "mineness restore" takes care of that.
    if [ -n "${2:-}" ]; then pgbackrest --stanza=engram --delta --recovery-option="$get" --type=time --target="$2" --target-action=promote restore
    else pgbackrest --stanza=engram --delta --recovery-option="$get" restore; fi ;;
  loop)
    trap 'exit 0' TERM INT
    while true; do
      # Each in its own process, so that a failure does not end the loop.
      fresh backup '24 hours' || "$0" now || echo "The backup failed" >&2
      fresh restore_check '30 days' || "$0" check || echo "The restore check failed" >&2
      sleep 300 &
      wait $!
    done ;;
esac
