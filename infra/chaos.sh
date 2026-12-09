#!/usr/bin/env bash
# Kịch bản lỗi và khôi phục (demo "Lỗi và khôi phục"). Kịch bản đầy đủ: docs/phase-cloud/khoi-phuc.md
#
#   bash infra/chaos.sh backend      # kill backend, đo thời gian /api/health ok trở lại
#   bash infra/chaos.sh db           # kill database
#   bash infra/chaos.sh worker       # kill worker, đo outbox tồn đọng rồi xử lý hết
#   bash infra/chaos.sh scoring      # kill dịch vụ chấm điểm, worker chuyển sang chỉ dùng luật
#   bash infra/chaos.sh caddy        # kill reverse proxy, đo thời gian trang ngừng
#
# Mô phỏng tiến trình chết đột ngột (crash, hết RAM): gửi SIGKILL tới tiến trình chính của
# container từ PID namespace của máy chủ docker. Docker thấy container tự chết nên
# restart: unless-stopped bật lại. KHÔNG dùng `docker kill`/`docker stop`: Docker coi đó là dừng
# chủ động và không bật lại, demo sẽ thấy container nằm im.
#
# HEALTH_URL mặc định http://127.0.0.1:3000/api/health (đi thẳng vào backend). Với caddy dùng
# https://<DOMAIN>/api/health, ví dụ: HEALTH_URL=https://insecurebanking.duckdns.org/api/health
set -euo pipefail

cd "$(dirname "$0")/.."

service="${1:-}"
case "$service" in
  backend | db | worker | scoring | caddy | frontend) ;;
  *)
    echo "Cách dùng: bash infra/chaos.sh <backend|db|worker|scoring|caddy|frontend>" >&2
    exit 1
    ;;
esac

container="banking-$service"
TIMEOUT="${TIMEOUT:-300}"
if [ "$service" = caddy ] || [ "$service" = frontend ]; then
  domain=$(grep -E '^DOMAIN=' .env 2>/dev/null | tail -1 | cut -d= -f2-)
  HEALTH_URL="${HEALTH_URL:-https://${domain:-localhost}/api/health}"
else
  HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
fi

psql() {
  docker compose exec -T db psql -U "${DB_USER:-bank}" -d "${DB_NAME:-banking}" -tAc "$1" 2>/dev/null || echo "?"
}
health() { curl -ksf -m 2 -o /dev/null "$HEALTH_URL"; }
now() { date +%s.%N 2>/dev/null | cut -c1-14; }
elapsed() { awk -v a="$1" -v b="$(now)" 'BEGIN { printf "%.1f", b - a }'; }

echo "== Trước sự cố ($(date +%T))"
docker inspect -f "$container: {{.State.Status}}, restart lần {{.RestartCount}}" "$container"
health && echo "health: ok ($HEALTH_URL)" || echo "health: LỖI trước khi kill ($HEALTH_URL)"
echo "tổng số dư: $(psql 'SELECT sum(balance) FROM accounts'), outbox pending: $(psql "SELECT count(*) FROM outbox_events WHERE status = 'pending'")"

echo
echo "== SIGKILL tiến trình chính của $container ($(date +%T))"
start=$(now)
pid=$(docker inspect -f '{{.State.Pid}}' "$container")
# Chạy kill trong một container tạm dùng chung PID namespace với máy chủ docker: chạy được cả
# trên Linux (không cần sudo) và Docker Desktop (tiến trình nằm trong VM)
docker run --rm --pid=host alpine:3.20 kill -9 "$pid"

# Đợi container chạy lại
first_fail=""
while true; do
  state=$(docker inspect -f '{{.State.Status}}' "$container" 2>/dev/null || echo missing)
  if ! health && [ -z "$first_fail" ]; then first_fail=$(elapsed "$start"); fi
  [ "$state" = running ] && break
  if awk -v e="$(elapsed "$start")" -v t="$TIMEOUT" 'BEGIN { exit !(e > t) }'; then
    echo "Container không chạy lại sau ${TIMEOUT} giây (state: $state)" >&2
    exit 1
  fi
  sleep 0.5
done
echo "container chạy lại sau $(elapsed "$start") giây"

# Đợi health ok
while ! health; do
  if awk -v e="$(elapsed "$start")" -v t="$TIMEOUT" 'BEGIN { exit !(e > t) }'; then
    echo "/api/health chưa ok sau ${TIMEOUT} giây" >&2
    exit 1
  fi
  sleep 0.5
done
recovered=$(elapsed "$start")
if [ -n "$first_fail" ]; then
  echo "health ok trở lại sau $recovered giây kể từ lúc kill (bắt đầu lỗi ở giây $first_fail)"
else
  echo "health không bị ảnh hưởng trong suốt sự cố (container tự lên lại sau $recovered giây)"
fi

if [ "$service" = worker ]; then
  echo "Đợi worker xử lý hết outbox tồn đọng..."
  while [ "$(psql "SELECT count(*) FROM outbox_events WHERE status = 'pending' AND available_at <= now()")" != 0 ]; do
    if awk -v e="$(elapsed "$start")" -v t="$TIMEOUT" 'BEGIN { exit !(e > t) }'; then
      echo "Outbox vẫn tồn đọng sau ${TIMEOUT} giây" >&2
      exit 1
    fi
    sleep 1
  done
  echo "outbox hết tồn đọng sau $(elapsed "$start") giây"
fi

echo
echo "== Sau sự cố ($(date +%T))"
docker inspect -f "$container: {{.State.Status}}, restart lần {{.RestartCount}}" "$container"
echo "tổng số dư: $(psql 'SELECT sum(balance) FROM accounts') (phải bằng 0)"
echo "giao dịch processing: $(psql "SELECT count(*) FROM transactions WHERE status = 'processing'") (treo quá 15 phút thì job quét xử lý)"
echo "outbox: $(psql "SELECT string_agg(status || '=' || n, ', ') FROM (SELECT status, count(*) n FROM outbox_events GROUP BY 1) t")"
echo
echo "Ghi vào docs/phase-cloud/khoi-phuc.md: thời gian khôi phục $recovered giây, kèm ảnh Grafana lúc sự cố"
