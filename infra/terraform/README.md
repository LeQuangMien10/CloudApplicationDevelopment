# Terraform: hạ tầng AWS

Mô tả bằng code toàn bộ phần hạ tầng đang dùng (ADR 006: một máy EC2 chạy docker compose). Trước đây các tài nguyên này tạo tay theo `infra/README.md`.

| File | Tài nguyên |
|---|---|
| `network.tf` | Security group trong VPC mặc định: 22 chỉ cho `admin_cidrs`, 80 và 443 TCP, 443 UDP cho mọi nơi. Không mở 3000, 8080, 5433 |
| `ec2.tf` | EC2 Ubuntu 24.04 `t3.small`, ổ gp3 20 GB mã hóa, bắt buộc IMDSv2, Elastic IP. `user_data` cài Docker, aws CLI, swap 2 GB, clone repo, đặt `SECRETS_SOURCE=ssm` |
| `iam.tf` | Role `banking-ec2-backup` gắn vào EC2: đọc/ghi bucket backup, **chỉ đọc** secret dưới `/banking/prod`. IAM user `github-deploy` chỉ được thêm/xóa rule trên đúng security group |
| `s3.tf` | Bucket backup: chặn public, mã hóa, xóa object sau 7 ngày, `prevent_destroy` |
| `budget.tf` | Budget tháng 30 USD, cảnh báo 50/80/100% thực tế và 100% dự báo. Chỉ tạo khi đặt `budget_emails` |

**Không nằm trong Terraform:**
- **Giá trị secret:** nếu Terraform tạo thì giá trị nằm trong state. Đưa lên SSM bằng `infra/secrets.sh push`, xem `infra/README.md` mục "Secret".
- **Access key của `github-deploy`:** lý do tương tự, tạo tay trên Console.
- **Key pair `.pem`:** tạo tay.
- **Domain DuckDNS:** dịch vụ ngoài AWS.

## Cài đặt

```bash
brew install terraform awscli          # hoặc: docker run --rm -it -v "$PWD":/tf -w /tf hashicorp/terraform:1.13 ...
aws configure                          # access key của IAM user quản trị (không dùng root)
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars   # điền key_name, admin_cidrs, backup_bucket_name
terraform init
```

`terraform.tfvars` và `terraform.tfstate` đã có trong `.gitignore`, không commit. State chứa ID tài nguyên và policy, không chứa secret.

## Cách 1: nhận quản lý hạ tầng đang chạy (import)

Máy `insecurebanking.duckdns.org` đang chạy. Cách này không phải tạo lại máy, không mất dữ liệu và chứng chỉ.

Tra ID trên Console (EC2, VPC, S3), rồi:

```bash
terraform import aws_instance.app i-0123456789abcdef0
terraform import aws_eip.app eipalloc-0123456789abcdef0
terraform import aws_eip_association.app eipassoc-0123456789abcdef0
terraform import aws_security_group.web sg-0123456789abcdef0
terraform import aws_s3_bucket.backup insecurebanking-backup-<account id>
terraform import aws_iam_role.ec2 banking-ec2-backup
terraform import aws_iam_instance_profile.ec2 banking-ec2-backup
terraform import aws_iam_user.github_deploy github-deploy
```

Rule của security group tạo tay trên Console nằm trong SG. Terraform quản lý mỗi rule thành một resource riêng, nên có 2 cách:
- Import từng rule: `terraform import 'aws_vpc_security_group_ingress_rule.https' sgr-...`. ID `sgr-...` xem ở tab *Inbound rules*.
- Xóa rule cũ trên Console rồi để Terraform tạo lại. HTTPS mất vài giây.

Sau đó chạy `terraform plan`:
- Các resource chưa import (policy, public access block, lifecycle, encryption, rule SG) hiện `create`. Phần này bình thường.
- **Không được có `destroy` hoặc `must be replaced` với `aws_instance.app`, `aws_eip.app`, `aws_s3_bucket.backup`.** Nếu thấy thì dừng lại, sửa biến cho khớp với máy thật (`instance_type`, `root_volume_gb`, `key_name`).

Plan ổn thì chạy `terraform apply`.

## Cách 2: dựng môi trường mới

Dùng để demo IaC, hoặc khi máy cũ mất.

```bash
terraform apply
```

1. Trỏ domain DuckDNS về output `public_ip`.
2. Đưa secret lên SSM: `bash infra/secrets.sh push <file .env có secret>`.
3. SSH vào máy, sửa `DOMAIN` và `CORS_ORIGIN` trong `~/CloudApplicationDevelopment/.env`, rồi chạy `bash infra/deploy.sh`.
4. Cập nhật `EC2_HOST`, `EC2_KNOWN_HOSTS`, `EC2_SECURITY_GROUP_ID` trong GitHub environment `production`.
5. Nếu cần chuyển dữ liệu: `bash infra/restore.sh s3://...`.

Dỡ môi trường demo bằng `terraform destroy`. Bucket backup có `prevent_destroy` nên lệnh này báo lỗi. Muốn giữ bucket: `terraform state rm aws_s3_bucket.backup` (và các resource `aws_s3_bucket_*`), rồi chạy `destroy` lại.

## Lưu ý

- Đổi `instance_type` thì máy phải stop rồi start, mất khoảng 1 phút downtime. Elastic IP giữ nguyên.
- `ami` và `user_data` nằm trong `ignore_changes`. Ubuntu ra AMI mới không làm Terraform đòi thay máy.
- Rule cổng 22 tạm thời do `deploy.yml` thêm cho IP runner không bị Terraform xóa, vì mỗi rule là một resource riêng.
