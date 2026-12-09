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

Máy `insecurebanking.duckdns.org` đang chạy. Cách này không tạo lại máy, nên không mất dữ liệu và chứng chỉ. Chạy được trong **AWS CloudShell**, không cần access key trên máy mình.

```bash
bash import.sh 32.237.40.215    # dò ID theo Elastic IP, sinh imports.tf và terraform.tfvars (chỉ đọc AWS)
terraform init
terraform plan
```

`import.sh` làm các việc sau:
- Tìm máy, Elastic IP, security group, các rule (22 cho IP quản trị, 80, 443, egress), role `banking-ec2-backup`, user `github-deploy`, bucket backup (nếu đã có).
- Ghi tất cả vào `imports.tf` dưới dạng khối `import {}`.
- Sinh `terraform.tfvars` khớp máy thật: key pair, loại máy, dung lượng ổ, ổ có mã hóa hay không, IP SSH.

Rule lạ (ví dụ cổng 3000 còn sót từ Phase 1) được in `CHÚ Ý`. Terraform không quản lý và không xóa các rule đó, nên xóa tay trên Console.

Đọc `terraform plan`:
- `will be imported`: tài nguyên đã có, Terraform nhận quản lý.
- `will be created`: bucket backup, các cấu hình của bucket, rule chưa có. Phần này bình thường.
- `will be updated in-place`: thêm tag, bắt buộc IMDSv2, cập nhật policy. Không làm gián đoạn.
- **Không được có `destroy` hoặc `must be replaced`.** Nếu có thì dừng lại, đừng apply.

Plan ổn thì chạy `terraform apply`, sau đó xóa `imports.tf`. Tải `terraform.tfstate` về máy mình để giữ (Actions → Download file), không commit file này.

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
