#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
cleanup() {
  rm -rf -- "$tmp"
}
trap cleanup EXIT

fake_bin="$tmp/bin"
media="$tmp/media"
backups="$tmp/backups"
mkdir -p "$fake_bin" "$media" "$backups"
printf 'stable-media\n' >"$media/stable.txt"
printf 'second media fixture\n' >"$media/second.txt"
printf 'third media fixture\n' >"$media/third.txt"

cat >"$fake_bin/pg_dump" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
output=""
if [[ "${1:-}" == "--version" ]]; then
  printf 'pg_dump (PostgreSQL) %s\n' "${PHOBO_TEST_DUMP_VERSION:-16.9}"
  exit 0
fi
for arg in "$@"; do
  case "$arg" in
    --file=*) output="${arg#--file=}" ;;
  esac
done
[[ -n "$output" ]]
printf 'fake-custom-format-dump\n' >"$output"
EOF

cat >"$fake_bin/pg_restore" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ "${1:-}" == "--version" ]]
printf 'pg_restore (PostgreSQL) %s\n' "${PHOBO_TEST_RESTORE_VERSION:-16.9}"
EOF

cat >"$fake_bin/psql" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
query="$*"
case "$query" in
  *organizations*) printf '3\n' ;;
  *users*) printf '5\n' ;;
  *facebook_pages*) printf '7\n' ;;
  *publications*)
    if [[ "${PHOBO_TEST_RACE:-0}" == "1" ]]; then
      state="${PHOBO_TEST_RACE_FILE:?}"
      value=11
      if [[ -f "$state" ]]; then
        value=12
      fi
      : >"$state"
      printf '%s\n' "$value"
    else
      printf '11\n'
    fi
    ;;
  *audit_logs*) printf '13\n' ;;
  *) exit 2 ;;
esac
EOF

cat >"$fake_bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
action="${1:-}"
shift || true
case "$action" in
  run)
    printf 'fake-restore-container\n'
    ;;
  cp | rm)
    ;;
  exec)
    args="$*"
    case "$args" in
      *"pg_dump --version"*) printf 'pg_dump (PostgreSQL) 16.9\n' ;;
      *"pg_restore --version"*) printf 'pg_restore (PostgreSQL) %s\n' "${PHOBO_TEST_CONTAINER_RESTORE_VERSION:-16.9}" ;;
      *pg_isready*) printf '1\n' ;;
      *pg_restore*) ;;
      *organizations*) printf '3\n' ;;
      *users*) printf '5\n' ;;
      *facebook_pages*) printf '7\n' ;;
      *publications*) printf '11\n' ;;
      *audit_logs*) printf '13\n' ;;
      *) exit 2 ;;
    esac
    ;;
  *)
    exit 2
    ;;
esac
EOF

cat >"$fake_bin/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'CALL\n' >>"${PHOBO_TEST_CURL_LOG:?}"
printf '%s\n' "$@" >>"$PHOBO_TEST_CURL_LOG"
EOF

chmod +x "$fake_bin/pg_dump" "$fake_bin/pg_restore" "$fake_bin/psql" "$fake_bin/docker" "$fake_bin/curl"
export PATH="$fake_bin:$PATH"
export PG_DUMP_MODE=direct
export MEDIA_MODE=direct
export DATABASE_URL='postgresql://test:secret@localhost:5432/phobo'
export MEDIA_PATH="$media"
export BACKUP_ROOT="$backups"
export BACKUP_KEEP_DAYS=14

if PHOBO_TEST_DUMP_VERSION=17.0 "$SCRIPT_DIR/backup.sh" >"$tmp/version-error.log" 2>&1; then
  printf 'backup accepted PostgreSQL 17 pg_dump\n' >&2
  exit 1
fi
grep -q 'PostgreSQL 16 clients required' "$tmp/version-error.log"
if PHOBO_TEST_RESTORE_VERSION=15.9 "$SCRIPT_DIR/backup.sh" >"$tmp/version-error.log" 2>&1; then
  printf 'backup accepted PostgreSQL 15 pg_restore\n' >&2
  exit 1
fi
grep -q 'PostgreSQL 16 clients required' "$tmp/version-error.log"
[[ ! -e "$backups/manifest.json" && ! -e "$backups/last-ok" ]]

telegram_log="$tmp/telegram-curl.log"
export PHOBO_TEST_CURL_LOG="$telegram_log"
TELEGRAM_BOT_TOKEN='test-token' TELEGRAM_CHAT_ID='chat-ci' \
  "$SCRIPT_DIR/notify-telegram.sh" 'OPS-02 notify self-test'
cat >"$tmp/telegram-curl.expected" <<'EOF'
CALL
--fail
--silent
--show-error
--max-time
15
--data-urlencode
chat_id=chat-ci
--data-urlencode
text=OPS-02 notify self-test
https://api.telegram.org/bottest-token/sendMessage
EOF
diff -u "$tmp/telegram-curl.expected" "$telegram_log"

"$SCRIPT_DIR/backup.sh"
sleep 1.1
"$SCRIPT_DIR/backup.sh"

mapfile -t manifests < <(find "$backups/manifests" -maxdepth 1 -type f -name '*.json' | LC_ALL=C sort)
(("${#manifests[@]}" == 2)) || {
  printf 'expected two immutable manifests\n' >&2
  exit 1
}

first_media="$(
  python3 - "${manifests[0]}" "$backups" <<'PY'
import json
import os
import sys
with open(sys.argv[1], "r", encoding="utf-8") as handle:
    manifest = json.load(handle)
print(os.path.join(sys.argv[2], manifest["media"]["dir"], "stable.txt"))
PY
)"
second_media="$(
  python3 - "${manifests[1]}" "$backups" <<'PY'
import json
import os
import sys
with open(sys.argv[1], "r", encoding="utf-8") as handle:
    manifest = json.load(handle)
print(os.path.join(sys.argv[2], manifest["media"]["dir"], "stable.txt"))
PY
)"

[[ "$(stat -c '%i' "$first_media")" == "$(stat -c '%i' "$second_media")" ]] || {
  printf 'rsync --link-dest did not hard-link unchanged media\n' >&2
  exit 1
}

python3 - "$backups/manifest.json" <<'PY'
import json
import sys
with open(sys.argv[1], "r", encoding="utf-8") as handle:
    manifest = json.load(handle)
assert set(manifest) == {"created_at", "git_sha", "db", "media"}
assert set(manifest["db"]["tables"]) == {
    "organizations", "users", "facebook_pages", "publications", "audit_logs"
}
assert manifest["media"]["files"] == 3
assert manifest["media"]["bytes"] > 0
assert len(manifest["media"]["sha256_samples"]) == 3
PY

"$SCRIPT_DIR/restore-test.sh"
if PHOBO_TEST_CONTAINER_RESTORE_VERSION=15.9 "$SCRIPT_DIR/restore-test.sh" >"$tmp/version-error.log" 2>&1; then
  printf 'restore-test accepted PostgreSQL 15 pg_restore\n' >&2
  exit 1
fi
grep -q 'PostgreSQL 16 clients required' "$tmp/version-error.log"

# A media change with identical byte count must still fail the sample hash check.
sample_snapshot="$(dirname "$second_media")"
printf 'Stable-media\n' >"$sample_snapshot/stable.txt"
if "$SCRIPT_DIR/restore-test.sh"; then
  printf 'restore-test accepted media with a changed hash\n' >&2
  exit 1
fi
printf 'stable-media\n' >"$sample_snapshot/stable.txt"

tampered="$tmp/tampered-manifest.json"
cp "$backups/manifest.json" "$tampered"
python3 - "$tampered" <<'PY'
import json
import sys
path = sys.argv[1]
with open(path, "r", encoding="utf-8") as handle:
    manifest = json.load(handle)
manifest["db"]["tables"]["publications"] += 1
with open(path, "w", encoding="utf-8") as handle:
    json.dump(manifest, handle)
PY

if "$SCRIPT_DIR/restore-test.sh" --manifest "$tampered"; then
  printf 'tampered manifest unexpectedly passed restore-test\n' >&2
  exit 1
fi

latest_dump="$(
  python3 - "$backups/manifest.json" "$backups" <<'PY'
import json
import os
import sys
with open(sys.argv[1], "r", encoding="utf-8") as handle:
    manifest = json.load(handle)
print(os.path.join(sys.argv[2], manifest["db"]["file"]))
PY
)"
if "$SCRIPT_DIR/restore.sh" "$latest_dump" >/dev/null 2>&1; then
  printf 'restore without --yes unexpectedly succeeded\n' >&2
  exit 1
fi

race_backups="$tmp/race-backups"
mkdir -p "$race_backups"
if PHOBO_TEST_RACE=1 PHOBO_TEST_RACE_FILE="$tmp/race-state" BACKUP_ROOT="$race_backups" "$SCRIPT_DIR/backup.sh"; then
  printf 'backup unexpectedly succeeded while tracked counts changed\n' >&2
  exit 1
fi
[[ ! -e "$race_backups/manifest.json" && ! -e "$race_backups/last-ok" ]] || {
  printf 'failed backup must not publish manifest.json or last-ok\n' >&2
  exit 1
}

printf 'infra/backup self-test passed\n'
