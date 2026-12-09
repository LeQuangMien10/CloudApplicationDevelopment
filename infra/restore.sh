#!/usr/bin/env bash
# Khôi phục database từ file backup của infra/backup.sh. GHI ĐÈ toàn bộ dữ liệu hiện tại.
#
#   bash infra/restore.sh ~/backups/banking-20261208-100000.dump
#   bash infra/restore.sh s3://<bucket>/banking-20261208-100000.dump
#   bash infra/restore.sh latest          # bản mới nhất trong BACKUP_DIR
#
# Dựng máy mới: chạy `docker compose up -d db backend` một lần trước. Backend khởi động sẽ tạo
# role banking_app và user bank_app; role thuộc cả cluster nên không nằm trong file backup,
# thiếu role thì lệnh GRANT trong backup lỗi.
#
# Các bước: dừng backend, worker (không còn ai ghi DB) -> pg_restore trong một transaction
# (lỗi thì giữ nguyên dữ liệu cũ) -> bật lại -> chờ /api/health -> in số liệu để đối chiếu.
set -euo pipefail

cd "$(dirname "$0")/.."

# Đọc đúng biến cần từ .env (không source cả file: giá trị có dấu cách làm bash lỗi).
# Biến môi trường đã đặt sẵn được ưu tiên hơn .env.
env_get() {
  local value
  value=$(grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- | sed -E 's/^["'\'']|["'\'']$//g')
  printf '%s' "${!1:-$value}"
}

DB_USER="$(env_get DB_USER)"; DB_USER="${DB_USER:-bank}"
DB_NAME="$(env_get DB_NAME)"; DB_NAME="${DB_NAME:-banking}"
BACKUP_DIR="$(env_get BACKUP_DIR)"; BACKUP_DIR="${BACKUP_DIR:-$HOME/backups}"
PORT="$(env_get PORT)"; PORT="${PORT:-3000}"

src="${1:-}"
if [ -z "$src" ]; then
  echo "Cách dùng: bash infra/restore.sh <file.dump | s3://bucket/file.dump | latest>" >&2
  exit 1
fi

if [ "$src" = latest ]; then
  src=$(ls -1t "$BACKUP_DIR"/banking-*.dump 2>/dev/null | head -1 || true)
  [ -n "$src" ] || { echo "Không có backup nào trong $BACKUP_DIR" >&2; exit 1; }
fi

if [[ "$src" == s3://* ]]; then
  local_file="$BACKUP_DIR/$(basename "$src")"
  mkdir -p "$BACKUP_DIR"
  aws s3 cp "$src" "$local_file" --only-show-errors
  src="$local_file"
fi

[ -f "$src" ] || { echo "Không thấy file $src" >&2; exit 1; }

if [ "${RESTORE_YES:-}" != 1 ]; then
  read -r -p "Ghi đè database '$DB_NAME' bằng $(basename "$src")? Gõ 'yes' để tiếp tục: " answer
  [ "$answer" = yes ] || { echo "Đã hủy"; exit 1; }
fi

started=$(date +%s)
echo "[$(date +%T)] Dừng backend và worker"
docker compose stop backend worker >/dev/null 2>&1

echo "[$(date +%T)] Đảm bảo db đang chạy"
docker compose up -d --wait db >/dev/null 2>&1

echo "[$(date +%T)] Khôi phục từ $(basename "$src")"
docker compose exec -T db pg_restore -U "$DB_USER" -d "$DB_NAME" \
  --clean --if-exists --single-transaction --exit-on-error <"$src"

echo "[$(date +%T)] Bật lại backend và worker"
docker compose up -d backend worker >/dev/null 2>&1

for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null || {
  echo "Backend chưa healthy sau 120 giây, xem: docker compose logs backend" >&2
  exit 1
}

echo "[$(date +%T)] Xong sau $(($(date +%s) - started)) giây (từ lúc dừng backend tới khi /api/health ok)"
echo "Số liệu sau khôi phục (tổng số dư phải bằng 0):"
docker compose exec -T db psql -U "$DB_USER" -d "$DB_NAME" -c "
  SELECT (SELECT count(*) FROM transactions) AS transactions,
         (SELECT max(created_at) FROM transactions) AS giao_dich_moi_nhat,
         (SELECT count(*) FROM ledger_entries) AS ledger_entries,
         (SELECT sum(balance) FROM accounts) AS tong_so_du"
