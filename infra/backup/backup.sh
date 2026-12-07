#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/backup/common.sh
source "$SCRIPT_DIR/common.sh"

umask 077
require_cmd python3
require_cmd sha256sum

if [[ "$PG_DUMP_MODE" == "direct" ]]; then
  require_cmd pg_dump
  require_cmd psql
  prepare_direct_pg_env
else
  require_cmd docker
fi
require_pg16_clients
if [[ "$MEDIA_MODE" == "direct" ]]; then
  require_cmd rsync
fi

timestamp="$(date -u +'%Y%m%dT%H%M%SZ')"
created_at="$(date -u +'%Y-%m-%dT%H:%M:%SZ')"
dump_rel="db/phobo-$timestamp.dump"
media_rel="media/$timestamp"
manifest_rel="manifests/$timestamp.json"

mkdir -p "$BACKUP_ROOT/db" "$BACKUP_ROOT/media" "$BACKUP_ROOT/manifests"

dump_tmp="$BACKUP_ROOT/db/.phobo-$timestamp.dump.tmp"
dump_final="$BACKUP_ROOT/$dump_rel"
media_tmp="$BACKUP_ROOT/media/.$timestamp.tmp"
media_final="$BACKUP_ROOT/$media_rel"
manifest_tmp="$BACKUP_ROOT/manifests/.$timestamp.json.tmp"
manifest_final="$BACKUP_ROOT/$manifest_rel"
counts_tmp="$BACKUP_ROOT/.counts-$timestamp.tmp"
counts_before_tmp="$BACKUP_ROOT/.counts-before-$timestamp.tmp"
complete=0

[[ ! -e "$dump_final" && ! -e "$media_final" && ! -e "$manifest_final" ]] ||
  die "backup timestamp collision: $timestamp"

cleanup() {
  rm -f -- "$dump_tmp" "$manifest_tmp" "$counts_tmp" "$counts_before_tmp" "$BACKUP_ROOT/.manifest.json.tmp" "$BACKUP_ROOT/.last-ok.tmp"
  rm -rf -- "$media_tmp"
  if [[ "$complete" != "1" ]]; then
    rm -f -- "$dump_final" "$manifest_final"
    rm -rf -- "$media_final"
  fi
}
trap cleanup EXIT

log "capturing table counts before dump"
capture_table_counts >"$counts_before_tmp"
log "creating PostgreSQL custom-format dump"
db_dump_custom "$dump_tmp"
[[ -s "$dump_tmp" ]] || die "pg_dump produced an empty file"
log "capturing table counts after dump"
capture_table_counts >"$counts_tmp"
cmp -s "$counts_before_tmp" "$counts_tmp" ||
  die "tracked table counts changed during pg_dump; retry backup"

previous="$(latest_media_snapshot || true)"
mkdir -p "$media_tmp"
log "creating linked media snapshot"
snapshot_media "$media_tmp" "$previous"

IFS=$'\t' read -r media_files media_bytes < <(media_stats "$media_tmp")
require_nonnegative_integer media_files "$media_files"
require_nonnegative_integer media_bytes "$media_bytes"
dump_sha="$(sha256_file "$dump_tmp")"
git_sha="$(git -C "$PHOBO_REPO_ROOT" rev-parse HEAD 2>/dev/null || printf 'unknown')"

mv -- "$dump_tmp" "$dump_final"
mv -- "$media_tmp" "$media_final"

write_manifest "$manifest_tmp" "$created_at" "$git_sha" "$dump_rel" "$dump_sha" "$counts_tmp" "$media_rel" "$media_files" "$media_bytes" "$media_final"
mv -- "$manifest_tmp" "$manifest_final"

cp -- "$manifest_final" "$BACKUP_ROOT/.manifest.json.tmp"
mv -- "$BACKUP_ROOT/.manifest.json.tmp" "$BACKUP_ROOT/manifest.json"
complete=1
prune_retention
printf '%s\n' "$created_at" >"$BACKUP_ROOT/.last-ok.tmp"
mv -- "$BACKUP_ROOT/.last-ok.tmp" "$BACKUP_ROOT/last-ok"

log "backup complete: $dump_rel, $media_rel, $manifest_rel"
