#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/backup/common.sh
source "$SCRIPT_DIR/common.sh"

usage() {
  cat >&2 <<'EOF'
Usage:
  restore.sh <dump> [media-dir] --yes [--manifest <manifest.json>]

Restores the production compose database. api/worker are stopped before the
destructive restore and started again only after restore + migrate succeed.
EOF
}

confirmed=0
manifest=""
positionals=()

while (($# > 0)); do
  case "$1" in
    --yes)
      confirmed=1
      shift
      ;;
    --manifest)
      (($# >= 2)) || {
        usage
        exit 2
      }
      manifest="$2"
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    -*)
      die "unknown option: $1"
      ;;
    *)
      positionals+=("$1")
      shift
      ;;
  esac
done

((confirmed == 1)) || die "restore is destructive; pass --yes to continue"
(("${#positionals[@]}" >= 1 && "${#positionals[@]}" <= 2)) || {
  usage
  exit 2
}

dump="${positionals[0]}"
media="${positionals[1]:-}"
[[ -f "$dump" ]] || die "dump not found: $dump"
if [[ -n "$media" ]]; then
  [[ -d "$media" ]] || die "media directory not found: $media"
fi

require_cmd docker
require_cmd python3
require_cmd sha256sum
[[ -f "$COMPOSE_FILE" ]] || die "compose file not found: $COMPOSE_FILE"
[[ -f "$ENV_FILE" ]] || die "environment file not found: $ENV_FILE"
[[ "$PG_DUMP_MODE" != "direct" ]] || die "restore.sh supports production compose mode only"
require_pg16_clients

if [[ -z "$manifest" ]]; then
  manifest="$(find_manifest_for_dump "$dump" 2>/dev/null || true)"
fi
if [[ -n "$manifest" ]]; then
  log "verifying dump against manifest"
  verify_manifest_dump "$manifest" "$dump"
  if [[ -n "$media" ]]; then
    verify_manifest_media "$manifest" "$media"
  fi
else
  log "WARNING: no manifest found for dump; checksum verification skipped"
fi

media_volume=""
if [[ -n "$media" ]]; then
  media_volume="$(resolve_media_volume)"
fi

capture_counts_best_effort() {
  local table
  local count
  for table in "${BACKUP_TABLES[@]}"; do
    if count="$(db_count_table "$table" 2>/dev/null)" && [[ "$count" =~ ^[0-9]+$ ]]; then
      printf '%s=%s\n' "$table" "$count"
    else
      printf '%s=unavailable\n' "$table"
    fi
  done
}

before_counts="$(capture_counts_best_effort)"
before_sha="$(printf '%s\n' "$before_counts" | counts_sha256)"
printf 'before_counts_sha256=%s\n%s\n' "$before_sha" "$before_counts"

log "stopping api and worker"
compose stop api worker

restore_succeeded=0
restore_notice() {
  if [[ "$restore_succeeded" != "1" ]]; then
    log "restore did not complete; api/worker remain stopped for operator review"
  fi
}
trap restore_notice EXIT

log "restoring PostgreSQL dump"
# shellcheck disable=SC2016 # Expanded by the shell inside the postgres container.
compose exec -T postgres sh -eu -c '
  export PGPASSWORD="${POSTGRES_PASSWORD:?}"
  exec pg_restore --clean --if-exists --exit-on-error --no-owner --no-privileges -U "${POSTGRES_USER:?}" -d "${POSTGRES_DB:?}"
' <"$dump"

if [[ -n "$media" ]]; then
  log "restoring media snapshot"
  restore_media_to_volume "$media" "$media_volume"
fi

log "applying forward migrations"
compose run --rm migrate

after_counts="$(capture_table_counts)"
after_sha="$(printf '%s\n' "$after_counts" | counts_sha256)"
printf 'after_counts_sha256=%s\n%s\n' "$after_sha" "$after_counts"

log "starting api and worker"
compose up -d api worker
restore_succeeded=1
log "restore complete"
