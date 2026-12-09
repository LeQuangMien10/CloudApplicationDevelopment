#!/usr/bin/env bash
# Dò hạ tầng đang chạy (tạo tay trên Console) và sinh hai file để Terraform nhận quản lý:
#   terraform.tfvars  giá trị biến khớp máy thật (key pair, loại máy, ổ đĩa, IP SSH)
#   imports.tf        khối import {} cho từng tài nguyên đã có
# Sau đó: terraform init && terraform plan  (plan hiện "import", không được có "destroy"/"replace")
#
#   bash import.sh 32.237.40.215      # Elastic IP của máy đang chạy
#
# Chỉ đọc AWS (describe/get/list), không sửa gì. Chạy được trong AWS CloudShell.
set -euo pipefail

cd "$(dirname "$0")"

EIP="${1:?Cách dùng: bash import.sh <Elastic IP>}"
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-ap-southeast-2}}"
export AWS_REGION="$REGION"
PROJECT=banking
ROLE="${PROJECT}-ec2-backup"

[ -e imports.tf ] && { echo "Đã có imports.tf, xóa đi nếu muốn sinh lại" >&2; exit 1; }

q() { aws "$@" --output text; }

account=$(q sts get-caller-identity --query Account)
echo "Tài khoản $account, vùng $REGION"

read -r alloc_id assoc_id instance_id < <(q ec2 describe-addresses --public-ips "$EIP" \
  --query 'Addresses[0].[AllocationId,AssociationId,InstanceId]')
[ "$instance_id" != None ] || { echo "Elastic IP $EIP chưa gắn vào máy nào" >&2; exit 1; }

read -r instance_type key_name profile_arn < <(q ec2 describe-instances --instance-ids "$instance_id" \
  --query 'Reservations[0].Instances[0].[InstanceType,KeyName,IamInstanceProfile.Arn]')
sg_ids=$(q ec2 describe-instances --instance-ids "$instance_id" \
  --query 'Reservations[0].Instances[0].SecurityGroups[].GroupId')
read -r -a sgs <<<"$sg_ids"
[ ${#sgs[@]} -eq 1 ] || { echo "Máy có ${#sgs[@]} security group, Terraform chỉ mô tả 1: ${sgs[*]}" >&2; exit 1; }
sg="${sgs[0]}"

root_dev=$(q ec2 describe-instances --instance-ids "$instance_id" \
  --query 'Reservations[0].Instances[0].RootDeviceName')
vol_id=$(q ec2 describe-instances --instance-ids "$instance_id" \
  --query "Reservations[0].Instances[0].BlockDeviceMappings[?DeviceName=='$root_dev'].Ebs.VolumeId | [0]")
read -r vol_size vol_type vol_enc < <(q ec2 describe-volumes --volume-ids "$vol_id" \
  --query 'Volumes[0].[Size,VolumeType,Encrypted]')
vol_enc=$(echo "$vol_enc" | tr '[:upper:]' '[:lower:]')

echo "Máy $instance_id ($instance_type, key $key_name), SG $sg, ổ $vol_size GB $vol_type mã hóa=$vol_enc"
[ "$vol_type" = gp3 ] || echo "CHÚ Ý: ổ đang là $vol_type, Terraform sẽ đổi sang gp3 (đổi tại chỗ, không mất dữ liệu)"
case "$profile_arn" in
  *"/$ROLE") ;;
  None) echo "CHÚ Ý: máy chưa gắn IAM role, apply sẽ gắn $ROLE" ;;
  *) echo "CHÚ Ý: máy đang gắn $profile_arn, khác $ROLE" ;;
esac

{
  echo "# Sinh bởi import.sh $(date -u +%F). Xóa file này sau khi terraform apply import xong."
  echo
  imp() { printf 'import {\n  to = %s\n  id = "%s"\n}\n\n' "$1" "$2"; }
  imp aws_instance.app "$instance_id"
  imp aws_eip.app "$alloc_id"
  imp aws_eip_association.app "$assoc_id"
  imp aws_security_group.web "$sg"

  # Rule của security group: rule nào khớp mô tả trong network.tf thì import, rule lạ thì để nguyên
  admin=()
  while read -r rule_id egress proto from to cidr desc; do
    [ "$cidr" != None ] || continue
    if [ "$egress" = True ]; then
      [ "$proto" = -1 ] && [ "$cidr" = 0.0.0.0/0 ] && imp aws_vpc_security_group_egress_rule.all "$rule_id"
      continue
    fi
    case "$proto:$from:$to:$cidr" in
      tcp:80:80:0.0.0.0/0) imp aws_vpc_security_group_ingress_rule.http "$rule_id" ;;
      tcp:443:443:0.0.0.0/0) imp aws_vpc_security_group_ingress_rule.https "$rule_id" ;;
      udp:443:443:0.0.0.0/0) imp aws_vpc_security_group_ingress_rule.http3 "$rule_id" ;;
      tcp:22:22:0.0.0.0/0) echo "CHÚ Ý: cổng 22 đang mở cho mọi nơi ($rule_id), Terraform không quản lý rule này, nên xóa tay" >&2 ;;
      tcp:22:22:*)
        if [ "$desc" = github-actions-deploy ]; then continue; fi
        imp "aws_vpc_security_group_ingress_rule.ssh[\"$cidr\"]" "$rule_id"
        admin+=("$cidr") ;;
      *) echo "CHÚ Ý: rule lạ $proto $from-$to từ $cidr ($rule_id), Terraform để nguyên" >&2 ;;
    esac
  done < <(q ec2 describe-security-group-rules --filters "Name=group-id,Values=$sg" \
    --query 'SecurityGroupRules[].[SecurityGroupRuleId,IsEgress,IpProtocol,FromPort,ToPort,CidrIpv4,Description]')

  if aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
    imp aws_iam_role.ec2 "$ROLE"
    if aws iam get-instance-profile --instance-profile-name "$ROLE" >/dev/null 2>&1; then
      imp aws_iam_instance_profile.ec2 "$ROLE"
    fi
    if aws iam get-role-policy --role-name "$ROLE" --policy-name "${PROJECT}-ec2-ssm" >/dev/null 2>&1; then
      imp aws_iam_role_policy.ec2 "$ROLE:${PROJECT}-ec2-ssm"
    fi
  fi

  if aws iam get-user --user-name github-deploy >/dev/null 2>&1; then
    imp aws_iam_user.github_deploy github-deploy
    if aws iam get-user-policy --user-name github-deploy --policy-name github-deploy-sg >/dev/null 2>&1; then
      imp aws_iam_user_policy.github_deploy github-deploy:github-deploy-sg
    fi
  fi

  bucket="insecurebanking-backup-$account"
  if aws s3api head-bucket --bucket "$bucket" >/dev/null 2>&1; then
    imp aws_s3_bucket.backup "$bucket"
  fi

  # Ghi admin_cidrs ra file tạm để phần sau dùng (khối { } chạy trong cùng shell)
  printf '%s\n' "${admin[@]}" >.admin_cidrs
} >imports.tf

mapfile -t admin_cidrs <.admin_cidrs
rm -f .admin_cidrs
if [ ${#admin_cidrs[@]} -eq 0 ] || [ -z "${admin_cidrs[0]}" ]; then
  echo "CHÚ Ý: không thấy rule SSH cho IP quản trị, đặt admin_cidrs trong terraform.tfvars bằng tay" >&2
  admin_list='"203.0.113.10/32"'
else
  admin_list=$(printf '"%s", ' "${admin_cidrs[@]}"); admin_list="${admin_list%, }"
fi

if [ -e terraform.tfvars ]; then
  echo "Đã có terraform.tfvars, không ghi đè. Đối chiếu với các giá trị trên" >&2
else
  cat >terraform.tfvars <<EOF
# Sinh bởi import.sh: khớp máy đang chạy để terraform plan không đòi thay máy
region                = "$REGION"
key_name              = "$key_name"
instance_type         = "$instance_type"
root_volume_gb        = $vol_size
root_volume_encrypted = $vol_enc
admin_cidrs           = [$admin_list]
backup_bucket_name    = "insecurebanking-backup-$account"
# budget_emails       = ["nhom@example.com"]
EOF
fi

echo
echo "Đã sinh imports.tf ($(grep -c '^import' imports.tf) tài nguyên) và terraform.tfvars."
echo "Tiếp theo: terraform init && terraform plan"
