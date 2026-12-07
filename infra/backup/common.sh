#!/usr/bin/env bash

# Shared helpers for PhoBo backup/restore scripts. Callers enable strict mode.

BACKUP_SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PHOBO_REPO_ROOT="$(cd -- "$BACKUP_SCRIPT_DIR/../.." && pwd)"
BACKUP_ROOT="${BACKUP_ROOT:-$PHOBO_REPO_ROOT/backups}"
ENV_FILE="${ENV_FILE:-$PHOBO_REPO_ROOT/.env.prod}"
COMPOSE_FILE="${COMPOSE_FILE:-$PHOBO_REPO_ROOT/infra/docker-compose.prod.yml}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
PG_DUMP_MODE="${PG_DUMP_MODE:-docker}"
MEDIA_MODE="${MEDIA_MODE:-$PG_DUMP_MODE}"
MEDIA_MOUNT_PATH="${MEDIA_MOUNT_PATH:-/var/phobo/media}"
RESTORE_TEST_IMAGE="${RESTORE_TEST_IMAGE:-postgres:16-alpine}"
RSYNC_HELPER_IMAGE="${RSYNC_HELPER_IMAGE:-alpine:3.20}"

BACKUP_TABLES=(organizations users facebook_pages publications audit_logs)

log() {
  printf '[phobo-backup] %s\n' "$*" >&2
}

die() {
  log "ERROR: $*"
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "missing required command: $1"
}

require_pg16_versions() {
  local dump_version="$1"
  local restore_version="$2"
  local version_pattern='\(PostgreSQL\) 16([.[:space:]]|$)'
  if [[ ! "$dump_version" =~ $version_pattern || ! "$restore_version" =~ $version_pattern ]]; then
    die "PostgreSQL 16 clients required (pg_dump and pg_restore); found: $dump_version; $restore_version. Pin postgresql-client-16 or use postgres:16."
  fi
  log "PostgreSQL client preflight: $dump_version; $restore_version"
}

require_pg16_clients() {
  local dump_version restore_version
  if [[ "$PG_DUMP_MODE" == "direct" ]]; then
    require_cmd pg_dump
    require_cmd pg_restore
    dump_version="$(pg_dump --version)" || die "cannot determine pg_dump version"
    restore_version="$(pg_restore --version)" || die "cannot determine pg_restore version"
  else
    dump_version="$(compose exec -T postgres pg_dump --version)" || die "cannot determine container pg_dump version"
    restore_version="$(compose exec -T postgres pg_restore --version)" || die "cannot determine container pg_restore version"
  fi
  require_pg16_versions "$dump_version" "$restore_version"
}

require_nonnegative_integer() {
  local name="$1"
  local value="$2"
  [[ "$value" =~ ^[0-9]+$ ]] || die "$name must be a non-negative integer"
}

absolute_path() {
  python3 - "$1" <<'PY'
import os
import sys
print(os.path.abspath(sys.argv[1]))
PY
}

compose() {
  local args=(-f "$COMPOSE_FILE")
  if [[ -f "$ENV_FILE" ]]; then
    args+=(--env-file "$ENV_FILE")
  elif [[ "$PG_DUMP_MODE" != "direct" ]]; then
    die "environment file not found: $ENV_FILE"
  fi
  PHOBO_ENV_FILE="$ENV_FILE" docker compose "${args[@]}" "$@"
}

prepare_direct_pg_env() {
  if [[ -n "${DATABASE_URL:-}" ]]; then
    require_cmd python3
    local parts=()
    local item
    while IFS= read -r -d '' item; do
      parts+=("$item")
    done < <(
      python3 - <<'PY'
import os
import sys
from urllib.parse import unquote, urlparse

url = urlparse(os.environ["DATABASE_URL"])
if url.scheme not in {"postgres", "postgresql"}:
    raise SystemExit("DATABASE_URL must use postgres/postgresql")
database = unquote(url.path.lstrip("/"))
values = [
    url.hostname or "",
    str(url.port or 5432),
    unquote(url.username or ""),
    unquote(url.password or ""),
    database,
]
for value in values:
    sys.stdout.write(value)
    sys.stdout.write("\0")
PY
    )
    (("${#parts[@]}" == 5)) || die "could not parse DATABASE_URL"
    export PGHOST="${parts[0]}"
    export PGPORT="${parts[1]}"
    export PGUSER="${parts[2]}"
    export PGPASSWORD="${parts[3]}"
    export PGDATABASE="${parts[4]}"
  fi

  : "${PGHOST:?PGHOST or DATABASE_URL is required in direct mode}"
  : "${PGUSER:?PGUSER or DATABASE_URL is required in direct mode}"
  : "${PGDATABASE:?PGDATABASE or DATABASE_URL is required in direct mode}"
  export PGPORT="${PGPORT:-5432}"
  export PGPASSWORD="${PGPASSWORD:-}"
}

db_query() {
  local sql="$1"
  if [[ "$PG_DUMP_MODE" == "direct" ]]; then
    psql -XAt -v ON_ERROR_STOP=1 -c "$sql"
    return
  fi

  # shellcheck disable=SC2016 # Expanded by the shell inside the postgres container.
  compose exec -T postgres sh -eu -c '
    export PGPASSWORD="${POSTGRES_PASSWORD:?}"
    exec psql -XAt -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:?}" -d "${POSTGRES_DB:?}" -c "$1"
  ' sh "$sql"
}

db_dump_custom() {
  local output="$1"
  if [[ "$PG_DUMP_MODE" == "direct" ]]; then
    pg_dump -Fc --no-owner --no-privileges --file="$output"
    return
  fi

  # shellcheck disable=SC2016 # Expanded by the shell inside the postgres container.
  compose exec -T postgres sh -eu -c '
    export PGPASSWORD="${POSTGRES_PASSWORD:?}"
    exec pg_dump -Fc --no-owner --no-privileges -U "${POSTGRES_USER:?}" -d "${POSTGRES_DB:?}"
  ' >"$output"
}

db_count_table() {
  local table="$1"
  case "$table" in
    organizations | users | facebook_pages | publications | audit_logs) ;;
    *) die "unsupported count table: $table" ;;
  esac
  db_query "SELECT count(*) FROM \"$table\";"
}

capture_table_counts() {
  local table
  local count
  for table in "${BACKUP_TABLES[@]}"; do
    count="$(db_count_table "$table")"
    [[ "$count" =~ ^[0-9]+$ ]] || die "invalid count for $table"
    printf '%s=%s\n' "$table" "$count"
  done
}

counts_sha256() {
  sha256sum | awk '{print $1}'
}

sha256_file() {
  sha256sum "$1" | awk '{print $1}'
}

media_stats() {
  python3 - "$1" <<'PY'
import os
import sys

root = sys.argv[1]
files = 0
total = 0
for current, dirs, names in os.walk(root):
    dirs.sort()
    names.sort()
    for name in names:
        path = os.path.join(current, name)
        if os.path.isfile(path):
            files += 1
            total += os.path.getsize(path)
print(f"{files}\t{total}")
PY
}

latest_media_snapshot() {
  local media_root="$BACKUP_ROOT/media"
  [[ -d "$media_root" ]] || return 0
  find "$media_root" -mindepth 1 -maxdepth 1 -type d ! -name '.*.tmp' -printf '%f\n' |
    LC_ALL=C sort | tail -n 1
}

resolve_media_volume() {
  if [[ -n "${MEDIA_VOLUME:-}" ]]; then
    printf '%s\n' "$MEDIA_VOLUME"
    return
  fi

  local service
  local container_id
  local volume
  for service in api worker; do
    container_id="$(compose ps -q "$service" 2>/dev/null || true)"
    [[ -n "$container_id" ]] || continue
    volume="$(docker inspect --format "{{range .Mounts}}{{if eq .Destination \"$MEDIA_MOUNT_PATH\"}}{{println .Name}}{{end}}{{end}}" "$container_id" | head -n 1)"
    if [[ -n "$volume" ]]; then
      printf '%s\n' "$volume"
      return
    fi
  done

  die "cannot resolve media volume; start api/worker or set MEDIA_VOLUME"
}

snapshot_media() {
  local destination="$1"
  local previous="$2"

  if [[ "$MEDIA_MODE" == "direct" ]]; then
    local source="${MEDIA_BACKUP_PATH:-${MEDIA_PATH:-}}"
    [[ -n "$source" ]] || die "MEDIA_PATH or MEDIA_BACKUP_PATH is required in direct mode"
    [[ -d "$source" ]] || die "media source does not exist: $source"
    local args=(-a --delete)
    if [[ -n "$previous" ]]; then
      args+=("--link-dest=$BACKUP_ROOT/media/$previous")
    fi
    rsync "${args[@]}" "$source/" "$destination/"
    return
  fi

  local volume
  volume="$(resolve_media_volume)"
  local backup_abs
  backup_abs="$(absolute_path "$BACKUP_ROOT")"
  local destination_name
  destination_name="$(basename -- "$destination")"

  # shellcheck disable=SC2016 # Positional parameters are expanded by the helper container shell.
  docker run --rm -v "$volume:/source:ro" -v "$backup_abs:/backup" "$RSYNC_HELPER_IMAGE" sh -eu -c '
      apk add --no-cache rsync >/dev/null
      destination="$1"
      previous="$2"
      if [ -n "$previous" ]; then
        exec rsync -a --delete --link-dest="../$previous" /source/ "/backup/media/$destination/"
      fi
      exec rsync -a --delete /source/ "/backup/media/$destination/"
    ' sh "$destination_name" "$previous"
}

write_manifest() {
  local output="$1"
  local created_at="$2"
  local git_sha="$3"
  local db_file="$4"
  local db_sha="$5"
  local counts_file="$6"
  local media_dir="$7"
  local media_files="$8"
  local media_bytes="$9"
  local media_source="${10}"

  python3 - "$output" "$created_at" "$git_sha" "$db_file" "$db_sha" "$counts_file" "$media_dir" "$media_files" "$media_bytes" "$media_source" <<'PY'
import hashlib
import json
import os
import sys

(
    output,
    created_at,
    git_sha,
    db_file,
    db_sha,
    counts_file,
    media_dir,
    media_files,
    media_bytes,
    media_source,
) = sys.argv[1:]

tables = {}
with open(counts_file, "r", encoding="utf-8") as handle:
    for line in handle:
        name, raw = line.rstrip("\n").split("=", 1)
        tables[name] = int(raw)

manifest = {
    "created_at": created_at,
    "git_sha": git_sha,
    "db": {
        "file": db_file,
        "sha256": db_sha,
        "tables": tables,
    },
    "media": {
        "dir": media_dir,
        "files": int(media_files),
        "bytes": int(media_bytes),
        "sha256_samples": [],
    },
}
for current, dirs, names in os.walk(media_source):
    dirs.sort()
    for name in sorted(names):
        path = os.path.join(current, name)
        if not os.path.isfile(path):
            continue
        relative = os.path.relpath(path, media_source).replace(os.sep, "/")
        digest = hashlib.sha256()
        with open(path, "rb") as sample:
            for chunk in iter(lambda: sample.read(1024 * 1024), b""):
                digest.update(chunk)
        manifest["media"]["sha256_samples"].append({"path": relative, "sha256": digest.hexdigest()})
        if len(manifest["media"]["sha256_samples"]) == 3:
            break
    if len(manifest["media"]["sha256_samples"]) == 3:
        break
with open(output, "w", encoding="utf-8") as handle:
    json.dump(manifest, handle, indent=2, sort_keys=True)
    handle.write("\n")
PY
}

manifest_get() {
  local manifest="$1"
  shift
  python3 - "$manifest" "$@" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as handle:
    value = json.load(handle)
for key in sys.argv[2:]:
    value = value[key]
if isinstance(value, bool):
    print("true" if value else "false")
elif isinstance(value, (str, int, float)):
    print(value)
else:
    raise SystemExit("manifest path is not scalar")
PY
}

find_manifest_for_dump() {
  local dump="$1"
  local basename_dump
  basename_dump="$(basename -- "$dump")"
  python3 - "$BACKUP_ROOT/manifests" "$basename_dump" <<'PY'
import glob
import json
import os
import sys

root, wanted = sys.argv[1:]
for path in sorted(glob.glob(os.path.join(root, "*.json")), reverse=True):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            manifest = json.load(handle)
        if os.path.basename(manifest["db"]["file"]) == wanted:
            print(path)
            raise SystemExit(0)
    except (KeyError, OSError, ValueError):
        continue
raise SystemExit(1)
PY
}

resolve_manifest_paths() {
  local manifest="$1"
  local dump_override="${2:-}"
  local media_override="${3:-}"

  local db_file
  local media_dir
  db_file="$(manifest_get "$manifest" db file)"
  media_dir="$(manifest_get "$manifest" media dir)"

  RESOLVED_DUMP="${dump_override:-$BACKUP_ROOT/$db_file}"
  RESOLVED_MEDIA="${media_override:-$BACKUP_ROOT/$media_dir}"
}

verify_manifest_artifacts() {
  local manifest="$1"
  local dump_override="${2:-}"
  local media_override="${3:-}"
  [[ -f "$manifest" ]] || die "manifest not found: $manifest"
  resolve_manifest_paths "$manifest" "$dump_override" "$media_override"
  [[ -f "$RESOLVED_DUMP" ]] || die "dump not found: $RESOLVED_DUMP"
  [[ -d "$RESOLVED_MEDIA" ]] || die "media snapshot not found: $RESOLVED_MEDIA"

  verify_manifest_dump "$manifest" "$RESOLVED_DUMP"
  verify_manifest_media "$manifest" "$RESOLVED_MEDIA"
}

verify_manifest_dump() {
  local manifest="$1"
  local dump="$2"
  [[ -f "$manifest" ]] || die "manifest not found: $manifest"
  [[ -f "$dump" ]] || die "dump not found: $dump"
  local expected_sha
  local actual_sha
  expected_sha="$(manifest_get "$manifest" db sha256)"
  actual_sha="$(sha256_file "$dump")"
  [[ "$actual_sha" == "$expected_sha" ]] || die "dump SHA-256 does not match manifest"
}

verify_manifest_media() {
  local manifest="$1"
  local media="$2"
  [[ -f "$manifest" ]] || die "manifest not found: $manifest"
  [[ -d "$media" ]] || die "media snapshot not found: $media"
  local expected_files
  local expected_bytes
  local actual_files
  local actual_bytes
  expected_files="$(manifest_get "$manifest" media files)"
  expected_bytes="$(manifest_get "$manifest" media bytes)"
  IFS=$'\t' read -r actual_files actual_bytes < <(media_stats "$media")
  [[ "$actual_files" == "$expected_files" ]] || die "media file count does not match manifest"
  [[ "$actual_bytes" == "$expected_bytes" ]] || die "media byte count does not match manifest"
  python3 - "$manifest" "$media" <<'PY' || die "media SHA-256 samples do not match manifest"
import hashlib
import json
import os
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    metadata = json.load(handle)["media"]
root = os.path.realpath(sys.argv[2])
samples = metadata.get("sha256_samples")
if not isinstance(samples, list) or len(samples) != min(3, metadata["files"]):
    raise SystemExit("missing or incorrect number of media SHA-256 samples")
for sample in samples:
    relative = sample["path"]
    path = os.path.realpath(os.path.join(root, relative))
    if not path.startswith(root + os.sep) or not os.path.isfile(path):
        raise SystemExit("invalid media sample path: " + relative)
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != sample["sha256"]:
        raise SystemExit("media sample hash mismatch: " + relative)
PY
}

restore_media_to_volume() {
  local source="$1"
  local volume="$2"
  [[ -d "$source" ]] || die "media restore source does not exist: $source"
  local source_abs
  source_abs="$(absolute_path "$source")"
  docker run --rm -v "$source_abs:/source:ro" -v "$volume:/target" "$RSYNC_HELPER_IMAGE" sh -eu -c '
      apk add --no-cache rsync >/dev/null
      exec rsync -a --delete /source/ /target/
    '
}

prune_retention() {
  require_nonnegative_integer BACKUP_KEEP_DAYS "$BACKUP_KEEP_DAYS"
  if [[ "$BACKUP_KEEP_DAYS" == "0" ]]; then
    return
  fi
  python3 - "$BACKUP_ROOT" "$BACKUP_KEEP_DAYS" <<'PY'
import os
import shutil
import sys
import time

root = os.path.abspath(sys.argv[1])
days = int(sys.argv[2])
cutoff = time.time() - days * 86400
targets = [
    (os.path.join(root, "db"), ".dump"),
    (os.path.join(root, "manifests"), ".json"),
]
for directory, suffix in targets:
    if not os.path.isdir(directory):
        continue
    for name in os.listdir(directory):
        path = os.path.join(directory, name)
        if os.path.isfile(path) and name.endswith(suffix) and os.path.getmtime(path) < cutoff:
            os.unlink(path)

media_root = os.path.join(root, "media")
if os.path.isdir(media_root):
    for name in os.listdir(media_root):
        path = os.path.join(media_root, name)
        if os.path.isdir(path) and not name.startswith(".") and os.path.getmtime(path) < cutoff:
            shutil.rmtree(path)
PY
}
