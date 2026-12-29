#!/usr/bin/env bash
# A real installation in Docker: install, back up, restore to a moment, update. Removes itself afterwards.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
export ENGRAM_PROJECT=engram-install-test ENGRAM_DATA="$work/data" ENGRAM_URL="http://localhost:${PORT:-8099}" ENGRAM_YES=1 ENGRAM_NO_PULL=1
compose() { docker compose --env-file "$ENGRAM_DATA/settings.env" -f setup/compose.yaml "$@"; }
sql() { compose exec -T db psql -U engram_owner -d engram -Atqc "$1"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
finish() {
  result=$?
  [ $result = 0 ] || ./mineness logs 2>&1 | tail -80
  compose down -v >/dev/null 2>&1 || true
  # The backup belongs to another user, so a container empties the folder.
  docker run --rm -v "$work:/work" alpine:3 sh -c 'rm -rf /work/data' >/dev/null 2>&1 || true
  rmdir "$work" 2>/dev/null || true
  exit $result
}
trap finish EXIT

echo "1. Install"
out=$(./mineness install)
code=$(grep -oE '[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}' <<<"$out") || fail "no one-time code"
curl -fsS "$ENGRAM_URL/" | grep -q '<div id="root"' || fail "the portal does not open"
curl -fsS -H 'content-type: application/json' -H "origin: $ENGRAM_URL" -d "{\"code\":\"$code\"}" "$ENGRAM_URL/api/setup/check" | grep -q true || fail "the code is refused"

echo "2. The parts keep their secrets apart"
compose exec -T web sh -c 'cat /run/engram/secrets/db_engram_owner' >/dev/null 2>&1 && fail "the web server can read the owner password"
compose exec -T web node -e "fetch('http://db:5432').catch(()=>{});require('fs').writeFileSync('/engram/x','x')" >/dev/null 2>&1 && fail "the web server can change its own files"

echo "3. Back up and check, with a saved key"
echo '{}' | ./mineness directory google admin@example.com >/dev/null
./mineness directory off >/dev/null
key=$(compose exec -T web ls /var/lib/engram/keys | tr -d '\r')
[ -n "$key" ] || fail "no key was saved"
key_in_backup() { compose exec -T backup sh -c 'tar -tzf "$(ls -t /backup/keys/keys-*.tgz | head -1)"' >"$work/keys" && grep -qF "$key" "$work/keys"; }
./mineness backup >/dev/null
key_in_backup || fail "the key is not in the backup"
# As an earlier version left it. The next start repairs it, and otherwise the backup in step 5 fails.
compose exec -T web chmod 600 "/var/lib/engram/keys/$key"
sql "select barrier.audit('test_before', 'test', null)" >/dev/null
sleep 2
moment=$(sql "select now()")
sleep 2
sql "select barrier.audit('test_after', 'test', null)" >/dev/null
./mineness check-backup | grep "can be restored" || fail "the backup check"

echo "4. Restore to the moment between two changes"
./mineness restore "$moment" >/dev/null
[ "$(sql "select string_agg(action, ',' order by action) from barrier.audit_log where action like 'test_%'")" = test_before ] || fail "the restore went to the wrong moment"
[ "$(sql 'select count(*) from barrier.audit_check()')" = 0 ] || fail "the audit log is damaged"
curl -fsS "$ENGRAM_URL/ready" >/dev/null || fail "Mineness does not run after the restore"

echo "5. Restore to the last moment"
./mineness backup >/dev/null || fail "the backup with a key from an earlier version"
sql "select barrier.audit('test_last', 'test', null)" >/dev/null
sql "select pg_switch_wal()" >/dev/null
sleep 5
./mineness restore >/dev/null
[ "$(sql "select count(*) from barrier.audit_log where action = 'test_last'")" = 1 ] || fail "the last change is lost"

echo "6. Update"
./mineness update | tail -1
./mineness status
compose exec -T worker true || fail "the background work does not run"
echo "7. Behind a tunnel, with another address"
./mineness address https://mineness.example.com >/dev/null
curl -fsS -H 'content-type: application/json' -H "origin: https://mineness.example.com" -d "{\"code\":\"wrong-code-1\"}" "$ENGRAM_URL/api/setup/check" | grep -q false || fail "the new address is refused"
grep -q '^ENGRAM_URL=https://mineness.example.com$' "$ENGRAM_DATA/settings.env" || fail "the new address is not saved"

echo "8. The test sign-in, with a code from the server"
password=$(./mineness test-people | sed -n "s/^ann@example.com  *//p")
[ -n "$password" ] || fail "no test people"
post() { curl -sS -H 'content-type: application/json' -H "origin: https://mineness.example.com" -D "$work/headers" -b "${jar:-none=1}" -d "$2" "$ENGRAM_URL$1"; }
post /auth/password "{\"email\":\"ann@example.com\",\"password\":\"$password\"}" | grep -q '"ok":true' || fail "the password is refused"
jar=$(sed -nE 's/^set-cookie: ([^;]+);.*/\1/ip' "$work/headers" | tr -d '\r')
code=$(./mineness sign-in-code ann@example.com | tail -1)
post /auth/password/code "{\"code\":\"$code\"}" | grep -q '"to"' || fail "the code from the server is refused"
rm "$work/headers" "$work/keys"

echo "9. Emptying a test installation"
sql "select 1 from barrier.principal" | grep -q 1 || fail "there was nobody to delete"
./mineness wipe >/dev/null
[ "$(sql "select count(*) from barrier.principal")" = 0 ] || fail "there are still people"
./mineness test-people >/dev/null || fail "no test people after emptying"
./mineness practice >"$work/practice" || fail "the practice command"
grep -q "mineness practice" "$work/practice" || fail "the practice command shows no help"
! ./mineness practice 1 >"$work/practice" || fail "practice without a region"
grep -q "no region called Projects" "$work/practice" || fail "practice gives no reason"
rm "$work/practice"
sql "insert into cortex.region (name, owner_id, owner_accepted_at) select 'Projects', id, now() from barrier.principal where name = 'Bob Test'" >/dev/null
./mineness practice many 3 | grep -q "Sent 3" || fail "the practice messages"
! ./mineness check-ai >"$work/check" || fail "the AI check says that all is well without a provider"
[ "$(grep -c "not connected" "$work/check")" = 3 ] || fail "the AI check does not say what is missing"
# Our own web server stands in for a provider that refuses.
sql "update brainstem.setting set value = '{\"url\":\"http://web:8080/api\"}' where key = 'ai.provider.own'" >/dev/null
sql "update brainstem.setting set value = '{\"provider\":\"own\",\"model\":\"x\",\"price\":{\"input\":0,\"output\":0}}' where key like 'ai.work.%'" >/dev/null
sleep 31
! ./mineness practice 1 >"$work/check" || fail "practice does not notice a refusal"
grep -qE "refused \(4[0-9][0-9]\)" "$work/check" || fail "practice does not say why the provider refused"
rm "$work/check"
./mineness backup | grep -q "Backup made" || fail "no backup after emptying"
./mineness check-backup | grep -q "can be restored" || fail "the backup check after emptying"

echo "The installation works."
