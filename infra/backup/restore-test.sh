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
media file/byte counts, then removes the temporary container.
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

container="phobo-restore-test-${RANDOM}-$$"
test_password="restore-test-${RANDOM}-${RANDOM}"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

log "starting isolated PostgreSQL restore container"
docker run -d --name "$container" --network none -e POSTGRES_PASSWORD="$test_password" -e POSTGRES_DB=phobo_restore "$RESTORE_TEST_IMAGE" >/dev/null

ready=0
for _ in {1..45}; do
  if docker exec "$container" pg_isready -U postgres -d phobo_restore >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
((ready == 1)) || die "temporary PostgreSQL did not become ready"

docker cp "$dump" "$container:/tmp/phobo.dump" >/dev/null
log "restoring backup into isolated PostgreSQL"
docker exec -e PGPASSWORD="$test_password" "$container" pg_restore --clean --if-exists --exit-on-error --no-owner --no-privileges -U postgres -d phobo_restore /tmp/phobo.dump >/dev/null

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

log "restore test passed: dump SHA, media stats and table counts match manifest"
