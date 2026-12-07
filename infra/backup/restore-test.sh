#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/backup/common.sh
source "$SCRIPT_DIR/common.sh"

usage() {
  cat >&2 <<'EOF'
Usage:
  restore-test.sh [--manifest <manifest.json>] [--dump <dump>] [--media <media-dir>]

Creates an isolated postgres:16 container with no published port, restores the
backup, compares five table counts to the manifest, verifies dump SHA-256 and
restored media file/byte counts plus up to three SHA-256 samples, then cleans up.
EOF
}

manifest="$BACKUP_ROOT/manifest.json"
dump_override=""
media_override=""

while (($# > 0)); do
  case "$1" in
    --manifest)
      (($# >= 2)) || {
        usage
        exit 2
      }
      manifest="$2"
      shift 2
      ;;
    --dump)
      (($# >= 2)) || {
        usage
        exit 2
      }
      dump_override="$2"
      shift 2
      ;;
    --media)
      (($# >= 2)) || {
        usage
        exit 2
      }
      media_override="$2"
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      die "unknown argument: $1"
      ;;
  esac
done

require_cmd docker
require_cmd python3
require_cmd sha256sum

verify_manifest_artifacts "$manifest" "$dump_override" "$media_override"
dump="$RESOLVED_DUMP"
media="$RESOLVED_MEDIA"

restored_media="$(mktemp -d)"
container="phobo-restore-test-${RANDOM}-$$"
test_password="restore-test-${RANDOM}-${RANDOM}"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf -- "$restored_media"
}
trap cleanup EXIT INT TERM

if command -v rsync >/dev/null 2>&1; then
  log "restoring media fixture with rsync -a"
  rsync -a -- "$media/" "$restored_media/"
else
  require_cmd cp
  log "rsync unavailable; restoring media fixture with cp -a fallback"
  cp -a -- "$media/." "$restored_media/"
fi
verify_manifest_media "$manifest" "$restored_media"

log "starting isolated PostgreSQL restore container"
docker run -d --name "$container" --network none -e POSTGRES_PASSWORD="$test_password" -e POSTGRES_DB=phobo_restore "$RESTORE_TEST_IMAGE" >/dev/null
dump_version="$(docker exec "$container" pg_dump --version)" || die "cannot determine restore-test pg_dump version"
restore_version="$(docker exec "$container" pg_restore --version)" || die "cannot determine restore-test pg_restore version"
require_pg16_versions "$dump_version" "$restore_version"

wait_for_postgres() {
  local ready=0
  for _ in $(seq 1 60); do
    if docker exec -e PGPASSWORD="$test_password" "$container" sh -c \
      'pg_isready -U postgres -d phobo_restore >/dev/null 2>&1 && psql -XAt -v ON_ERROR_STOP=1 -U postgres -d phobo_restore -c "SELECT 1" 2>/dev/null' | grep -qx '1'; then
      ready=1
      break
    fi
    sleep 1
  done
  ((ready == 1)) || die "temporary PostgreSQL did not become ready within 60 seconds"
}
wait_for_postgres

docker cp "$dump" "$container:/tmp/phobo.dump" >/dev/null
log "restoring backup into isolated PostgreSQL"
docker exec -e PGPASSWORD="$test_password" "$container" pg_restore --clean --if-exists --exit-on-error --no-owner --no-privileges -U postgres -d phobo_restore /tmp/phobo.dump >/dev/null
wait_for_postgres

failed=0
for table in "${BACKUP_TABLES[@]}"; do
  expected="$(manifest_get "$manifest" db tables "$table")"
  actual="$(
    docker exec -e PGPASSWORD="$test_password" "$container" psql -XAt -v ON_ERROR_STOP=1 -U postgres -d phobo_restore -c "SELECT count(*) FROM \"$table\";"
  )"
  if [[ "$actual" != "$expected" ]]; then
    log "count mismatch: $table expected=$expected actual=$actual"
    failed=1
  else
    log "count ok: $table=$actual"
  fi
done

if ((failed != 0)); then
  die "restore test failed: manifest table counts do not match restored database"
fi

log "restore test passed: dump SHA, restored media count/bytes/sample hashes and table counts match manifest"
