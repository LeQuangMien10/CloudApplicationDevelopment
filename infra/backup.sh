#!/usr/bin/env bash
# Backup database (docs/srs: mất tối đa 1 giờ dữ liệu, nên chạy mỗi giờ).
#
#   bash infra/backup.sh
#
# Cron trên server (crontab -e), xem infra/README.md mục "Backup và khôi phục":
#   0 * * * * bash /home/ubuntu/CloudApplicationDevelopment/infra/backup.sh >> /home/ubuntu/backups/backup.log 2>&1
#
# - pg_dump dạng custom (-Fc): đã nén, khôi phục bằng infra/restore.sh (pg_restore).
# - Đặt BACKUP_S3_BUCKET trong .env thì đẩy thêm một bản lên S3 (ngoài máy chủ). Quyền ghi S3
#   lấy từ IAM role gắn vào EC2, không lưu access key trên máy.
# - Giữ bản trên máy BACKUP_KEEP_HOURS giờ (mặc định 48). Bản trên S3 do Lifecycle rule của bucket xóa.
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
BACKUP_KEEP_HOURS="$(env_get BACKUP_KEEP_HOURS)"; BACKUP_KEEP_HOURS="${BACKUP_KEEP_HOURS:-48}"

mkdir -p "$BACKUP_DIR"
file="$BACKUP_DIR/banking-$(date -u +%Y%m%d-%H%M%S).dump"
tmp="$file.part"

started=$(date +%s)
# Ghi ra file tạm rồi mới đổi tên: backup lỗi giữa chừng không để lại file .dump hỏng
docker compose exec -T db pg_dump -U "$DB_USER" -d "$DB_NAME" -Fc >"$tmp"
mv "$tmp" "$file"

# Kiểm tra file đọc được (liệt kê mục lục), tránh có backup mà không khôi phục được
docker compose exec -T db pg_restore --list <"$file" >/dev/null

BACKUP_S3_BUCKET="$(env_get BACKUP_S3_BUCKET)"
if [ -n "$BACKUP_S3_BUCKET" ]; then
  aws s3 cp "$file" "s3://$BACKUP_S3_BUCKET/$(basename "$file")" --only-show-errors
  where="máy chủ và s3://$BACKUP_S3_BUCKET"
else
  where="máy chủ (chưa đặt BACKUP_S3_BUCKET, chưa có bản ngoài máy chủ)"
fi

find "$BACKUP_DIR" -name 'banking-*.dump' -mmin +"$((BACKUP_KEEP_HOURS * 60))" -delete
find "$BACKUP_DIR" -name 'banking-*.dump.part' -mmin +60 -delete

echo "$(date -u +%FT%TZ) backup ok: $(basename "$file"), $(du -h "$file" | cut -f1), $(($(date +%s) - started)) giây, lưu ở $where"
