#!/usr/bin/env bash
set -Eeuo pipefail

message="${1:-PhoBo backup job failed}"
token="${TELEGRAM_BOT_TOKEN:-}"
chat_id="${TELEGRAM_CHAT_ID:-}"

if [[ -z "$token" || -z "$chat_id" ]]; then
  exit 0
fi

command -v curl >/dev/null 2>&1 || {
  printf '[phobo-backup] Telegram configured but curl is unavailable\n' >&2
  exit 1
}

curl --fail --silent --show-error --max-time 15 \
  --data-urlencode "chat_id=$chat_id" \
  --data-urlencode "text=$message" \
  "https://api.telegram.org/bot$token/sendMessage" >/dev/null
