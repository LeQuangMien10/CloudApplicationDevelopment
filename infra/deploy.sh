#!/usr/bin/env bash
# Chạy trên server, trong thư mục repo, sau khi code đã ở đúng commit cần deploy.
# Workflow .github/workflows/deploy.yml gọi script này. Có thể chạy tay: git pull && bash infra/deploy.sh
set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "Thiếu .env trên server (xem infra/README.md, mục Deploy lên cloud)" >&2
  exit 1
fi

echo "Deploy commit $(git rev-parse --short HEAD): $(git log -1 --pretty=%s)"

# Secret lấy từ SSM Parameter Store khi .env có SECRETS_SOURCE=ssm (xem infra/secrets.sh).
# Lỗi đọc SSM thì dừng, không deploy với secret cũ hay thiếu.
if grep -qE '^SECRETS_SOURCE=ssm' .env; then
  bash infra/secrets.sh pull
fi

# Chặn deploy nếu .env thiếu secret hoặc còn giá trị dev công khai
bash infra/check-env.sh

# Build image mới và thay container. Service migrate chạy migration và tạo bank_app trước,
# xong (exit 0) thì backend và worker mới khởi động; migration lỗi thì `up` báo lỗi và dừng.
# Không dùng `down -v`: sẽ mất dữ liệu DB và chứng chỉ của Caddy.
docker compose up -d --build --remove-orphans

# Caddyfile mount dạng file: đổi nội dung thì compose không tạo lại container,
# nên reload để Caddy đọc cấu hình mới. Reload không làm rớt kết nối đang có.
# Caddyfile sai cú pháp thì reload lỗi, set -e làm deploy báo đỏ, Caddy giữ cấu hình cũ.
# -T vì script chạy qua SSH không có terminal.
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile

# Dọn image cũ không còn dùng để ổ 20GB không đầy sau nhiều lần deploy
docker image prune -f >/dev/null

docker compose ps
