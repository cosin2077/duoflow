#!/usr/bin/env bash
set -euo pipefail

git_ref="${1:-main}"
host="${WA_DEPLOY_HOST:-germany}"
repo_url="${WA_REPO_URL:-git@github.com:cosin2077/web-assist.git}"
server_subdir="${WA_SERVER_SUBDIR:-apps/server}"
env_file="${WA_ENV_FILE:-$(CDPATH= cd -- "$(dirname "$0")/.." && pwd -P)/.env}"
auth_file="${WA_DEPLOY_AUTH_FILE:-${WA_AUTH_FILE:-$(CDPATH= cd -- "$(dirname "$env_file")" && pwd -P)/wa_auth_users.env}}"

case "$git_ref" in
  ''|-*|*[!A-Za-z0-9._/-]*) printf 'Error: invalid git ref\n' >&2; exit 64 ;;
esac
[ -r "$env_file" ] || { printf 'Error: env file not found: %s\n' "$env_file" >&2; exit 1; }
[ -s "$auth_file" ] || {
  printf 'Error: deploy auth file not found or empty: %s\n' "$auth_file" >&2
  printf 'Set WA_DEPLOY_AUTH_FILE (or WA_AUTH_FILE) to a readable username|password|token file.\n' >&2
  exit 1
}

case "$server_subdir" in
  /*|*..*|*[!A-Za-z0-9._/-]*) printf 'Error: invalid server subdir\n' >&2; exit 64 ;;
esac

printf -v remote_command 'bash -s -- %q %q %q' "$repo_url" "$git_ref" "$server_subdir"
{
cat <<'REMOTE'
set -euo pipefail
umask 022
env_file=$(umask 077; mktemp /tmp/web-assist-env.XXXXXX)
auth_file=$(umask 077; mktemp /tmp/web-assist-auth.XXXXXX)
unit_file=$(umask 077; mktemp /tmp/web-assist-unit.XXXXXX)
trap 'rm -f "$env_file" "$auth_file" "$unit_file"' EXIT
trap 'exit 1' HUP INT TERM
base64 --decode > "$env_file" <<'WA_ENV_PAYLOAD'
REMOTE
base64 < "$env_file"
printf '\nWA_ENV_PAYLOAD\n'
cat <<'REMOTE'
base64 --decode > "$auth_file" <<'WA_AUTH_PAYLOAD'
REMOTE
base64 < "$auth_file"
printf '\nWA_AUTH_PAYLOAD\n'
cat <<'REMOTE'

repo_url="$1"
git_ref="$2"
server_subdir="$3"
repo_dir=/opt/web-assist-server/source
server_dir="$repo_dir${server_subdir:+/$server_subdir}"

mkdir -p /opt/web-assist-server
if [ ! -d "$repo_dir/.git" ]; then
  git clone --no-checkout "$repo_url" "$repo_dir"
fi
git -C "$repo_dir" fetch "$repo_url" "$git_ref"
git -C "$repo_dir" checkout --detach FETCH_HEAD

cd "$repo_dir"
if command -v pnpm >/dev/null 2>&1; then
  run_pnpm() { pnpm "$@"; }
elif command -v corepack >/dev/null 2>&1; then
  run_pnpm() { corepack pnpm "$@"; }
else
  printf 'Error: pnpm or corepack not found on remote host\n' >&2
  exit 127
fi
run_pnpm install --frozen-lockfile
if [ -n "$server_subdir" ]; then
  run_pnpm --filter @web-assist/server build
else
  run_pnpm build
fi
node_bin=$(type -P node || true)
[ -n "$node_bin" ] || { printf 'Error: node not found on remote host\n' >&2; exit 127; }
install -o web-assist -g web-assist -m 600 "$env_file" "$server_dir/.env"
install -d -o root -g root -m 700 /etc/web-assist
install -o root -g root -m 600 "$auth_file" /etc/web-assist/wa_auth_users.env
base_path=$(cd "$server_dir" && "$node_bin" --input-type=module -e 'import { loadConfig } from "./dist/config/config.js"; console.log(loadConfig(["--port", "8787", "--root", "/var/lib/web-assist"], {}).basePath)')
SERVER_DIR="$server_dir" NODE_BIN="$node_bin" awk '
  /^WorkingDirectory=/ { $0 = "WorkingDirectory=" ENVIRON["SERVER_DIR"] }
  /^ExecStart=/ { $0 = "ExecStart=" ENVIRON["NODE_BIN"] " " ENVIRON["SERVER_DIR"] "/dist/main.js --port 8787 --root /var/lib/web-assist --auth-file %d/auth-users" }
  { print }
' "$server_dir/deploy/systemd/web-assist-server.service" > "$unit_file"
install -o root -g root -m 644 "$unit_file" /etc/systemd/system/web-assist-server.service
systemctl daemon-reload
systemctl enable web-assist-server.service
systemctl restart web-assist-server.service

health="http://127.0.0.1:8787${base_path}/api/health/ready"
health_attempts=15
for attempt in $(seq 1 "$health_attempts"); do
  if curl -fsS --connect-timeout 2 --max-time 3 "$health" >/dev/null 2>&1; then
    printf 'Health check passed: %s\n' "$health"
    exit 0
  fi
  if [ "$attempt" -lt "$health_attempts" ]; then
    sleep 1
  fi
done
printf 'Error: health check failed after %s attempts: %s\n' "$health_attempts" "$health" >&2
systemctl status web-assist-server.service --no-pager || printf 'Warning: failed to collect systemctl status\n' >&2
journalctl -u web-assist-server.service -n 100 --no-pager || printf 'Warning: failed to collect service journal\n' >&2
exit 1
REMOTE
} | ssh "$host" "$remote_command"
