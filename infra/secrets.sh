#!/usr/bin/env bash
# Secret của production nằm trong AWS SSM Parameter Store (SecureString, mã hóa bằng KMS key
# aws/ssm, miễn phí với tham số Standard), không nằm trong repo và không phải gõ tay trên server.
#
#   bash infra/secrets.sh pull             # trên EC2: đọc SSM, ghi các secret vào .env (chmod 600)
#   bash infra/secrets.sh push [file|-]    # máy có quyền ssm:PutParameter: đẩy secret từ file .env
#                                          # (mặc định .env, "-" là stdin) lên SSM
#   bash infra/secrets.sh list             # in tên tham số đang có (không in giá trị)
#
# Tên tham số: <SSM_PREFIX>/<TÊN_BIẾN>, SSM_PREFIX mặc định /banking/prod (đặt trong .env hoặc biến
# môi trường). Ví dụ /banking/prod/JWT_SECRET.
#
# pull chỉ thay đúng các dòng secret trong .env, giữ nguyên cấu hình khác (DOMAIN, CORS_ORIGIN...).
# EC2 đọc SSM bằng IAM role của máy (Terraform tạo, xem infra/terraform), không lưu access key.
set -euo pipefail

cd "$(dirname "$0")/.."

# Biến được coi là secret. Thêm secret mới: thêm tên vào đây và vào infra/check-env.sh
SECRET_KEYS=(DB_PASSWORD DB_APP_PASSWORD JWT_SECRET GRAFANA_ADMIN_PASSWORD)

env_get() {
  local value
  value=$(grep -E "^$1=" "${2:-.env}" 2>/dev/null | tail -1 | cut -d= -f2- | sed -E 's/^["'\'']|["'\'']$//g')
  printf '%s' "${!1:-$value}"
}

SSM_PREFIX="$(env_get SSM_PREFIX)"; SSM_PREFIX="${SSM_PREFIX:-/banking/prod}"
SSM_PREFIX="${SSM_PREFIX%/}"

command -v aws >/dev/null || { echo "Thiếu aws CLI (sudo snap install aws-cli --classic)" >&2; exit 1; }

cmd="${1:-}"
case "$cmd" in
  pull)
    tmp=$(mktemp)
    trap 'rm -f "$tmp"' EXIT
    aws ssm get-parameters-by-path --path "$SSM_PREFIX" --with-decryption \
      --query 'Parameters[].[Name,Value]' --output text >"$tmp"

    touch .env
    chmod 600 .env
    missing=()
    for key in "${SECRET_KEYS[@]}"; do
      value=$(awk -F '\t' -v n="$SSM_PREFIX/$key" '$1 == n { sub(/^[^\t]*\t/, ""); print; exit }' "$tmp")
      if [ -z "$value" ]; then
        missing+=("$key")
        continue
      fi
      # Ghi lại .env: bỏ dòng cũ của biến này, thêm dòng mới ở cuối
      grep -v -E "^$key=" .env >"$tmp.env" || true
      printf '%s=%s\n' "$key" "$value" >>"$tmp.env"
      cat "$tmp.env" >.env
      rm -f "$tmp.env"
    done
    if [ ${#missing[@]} -gt 0 ]; then
      echo "Không có trong SSM ($SSM_PREFIX): ${missing[*]}. Giữ giá trị đang có trong .env" >&2
    fi
    echo "Đã cập nhật secret trong .env từ $SSM_PREFIX"
    ;;

  push)
    src="${2:-.env}"
    if [ "$src" = - ]; then
      src=$(mktemp)
      trap 'rm -f "$src"' EXIT
      cat >"$src"
    fi
    [ -f "$src" ] || { echo "Không thấy $src" >&2; exit 1; }
    for key in "${SECRET_KEYS[@]}"; do
      value=$(grep -E "^$key=" "$src" | tail -1 | cut -d= -f2- | sed -E 's/^["'\'']|["'\'']$//g' || true)
      if [ -z "$value" ]; then
        echo "Bỏ qua $key: trống trong $src"
        continue
      fi
      aws ssm put-parameter --name "$SSM_PREFIX/$key" --type SecureString \
        --value "$value" --overwrite >/dev/null
      echo "Đã ghi $SSM_PREFIX/$key"
    done
    ;;

  list)
    aws ssm get-parameters-by-path --path "$SSM_PREFIX" --query 'Parameters[].Name' --output text | tr '\t' '\n'
    ;;

  *)
    echo "Cách dùng: bash infra/secrets.sh <pull | push [file|-] | list>" >&2
    exit 1
    ;;
esac
