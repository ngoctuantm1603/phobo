#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$SCRIPT_DIR/docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/.env.prod}"

usage() {
  cat >&2 <<'EOF'
Usage: infra/phobo.sh <command> [args]

Commands:
  up            Start the production compose stack
  down          Stop the production compose stack
  logs [svc...] Follow compose logs
  migrate       Run the one-shot migrate service
  backup        Run infra/backup/backup.sh
  restore ...   Run infra/backup/restore.sh (requires --yes)
  restore-test  Run infra/backup/restore-test.sh
  build         Build production compose images
EOF
}

compose() {
  [[ -f "$ENV_FILE" ]] || {
    printf 'Environment file not found: %s\n' "$ENV_FILE" >&2
    exit 1
  }
  local args=(-f "$COMPOSE_FILE")
  args+=(--env-file "$ENV_FILE")
  PHOBO_ENV_FILE="$ENV_FILE" docker compose "${args[@]}" "$@"
}

command_name="${1:-}"
[[ -n "$command_name" ]] || {
  usage
  exit 2
}
shift

export COMPOSE_FILE ENV_FILE

case "$command_name" in
  up)
    compose run --rm migrate
    compose up -d
    ;;
  down)
    compose down
    ;;
  logs)
    compose logs -f "$@"
    ;;
  migrate)
    compose run --rm migrate
    ;;
  backup)
    exec "$SCRIPT_DIR/backup/backup.sh" "$@"
    ;;
  restore)
    exec "$SCRIPT_DIR/backup/restore.sh" "$@"
    ;;
  restore-test)
    exec "$SCRIPT_DIR/backup/restore-test.sh" "$@"
    ;;
  build)
    compose build
    ;;
  -h | --help | help)
    usage
    ;;
  *)
    usage
    printf 'Unknown command: %s\n' "$command_name" >&2
    exit 2
    ;;
esac
