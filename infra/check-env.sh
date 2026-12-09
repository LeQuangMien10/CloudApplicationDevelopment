#!/usr/bin/env bash
# Chặn deploy production khi .env thiếu secret hoặc còn giá trị dev.
# docker-compose.yml có giá trị mặc định để dev chạy được không cần .env (ví dụ
# JWT_SECRET=dev-only-secret-change-me); trên server mặc định đó là lỗ hổng, nên infra/deploy.sh
# gọi script này trước `docker compose up`. Chạy tay: bash infra/check-env.sh
set -euo pipefail

cd "$(dirname "$0")/.."

env_get() {
  grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- | sed -E 's/^["'\'']|["'\'']$//g' || true
}

errors=0
fail() { echo "check-env: $*" >&2; errors=1; }

[ -f .env ] || { echo "check-env: thiếu .env" >&2; exit 1; }

# Giá trị dev công khai trong repo (.env.example, docker-compose.yml, code)
dev_values() {
  case "$1" in
    DB_PASSWORD) echo "bank_dev_password" ;;
    DB_APP_PASSWORD) echo "bank_app_dev_password" ;;
    JWT_SECRET) echo "dev-only-secret-change-me change-me-to-a-long-random-string" ;;
    GRAFANA_ADMIN_PASSWORD) echo "admin-dev-only admin" ;;
  esac
}

for key in DB_PASSWORD DB_APP_PASSWORD JWT_SECRET; do
  value=$(env_get "$key")
  if [ -z "$value" ]; then
    fail "$key trống"
    continue
  fi
  for dev in $(dev_values "$key"); do
    if [ "$value" = "$dev" ]; then fail "$key đang là giá trị dev công khai"; fi
  done
done

jwt=$(env_get JWT_SECRET)
if [ -n "$jwt" ] && [ ${#jwt} -lt 32 ]; then fail "JWT_SECRET ngắn hơn 32 ký tự (dùng openssl rand -hex 32)"; fi

if [ -n "$(env_get DB_PASSWORD)" ] && [ "$(env_get DB_PASSWORD)" = "$(env_get DB_APP_PASSWORD)" ]; then
  fail "DB_PASSWORD và DB_APP_PASSWORD phải khác nhau"
fi

# Grafana chỉ chạy khi bật profile monitoring, nhưng nếu đặt thì không được là giá trị dev
grafana=$(env_get GRAFANA_ADMIN_PASSWORD)
for dev in $(dev_values GRAFANA_ADMIN_PASSWORD); do
  if [ "$grafana" = "$dev" ]; then fail "GRAFANA_ADMIN_PASSWORD đang là giá trị dev"; fi
done

if [ "$(env_get OTP_SANDBOX)" = true ]; then fail "OTP_SANDBOX=true trên production (lộ mã OTP trong response)"; fi
if [ -z "$(env_get DOMAIN)" ]; then fail "DOMAIN trống (Caddy sẽ dùng chứng chỉ tự ký cho localhost)"; fi

if [ $errors -ne 0 ]; then
  echo "check-env: .env chưa đạt cho production, dừng deploy (xem infra/README.md, mục Secret)" >&2
  exit 1
fi
echo "check-env: ok"
