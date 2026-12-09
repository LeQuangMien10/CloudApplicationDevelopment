variable "region" {
  description = "Vùng AWS. Máy đang chạy ở Sydney"
  type        = string
  default     = "ap-southeast-2"
}

variable "project" {
  description = "Tiền tố tên tài nguyên và tag Project"
  type        = string
  default     = "banking"
}

variable "instance_type" {
  description = "t3.small (2 GB RAM) là mức nhỏ nhất build được frontend trên máy (infra/README.md)"
  type        = string
  default     = "t3.small"
}

variable "root_volume_gb" {
  description = "Dung lượng ổ gốc (GB)"
  type        = number
  default     = 20
}

variable "root_volume_encrypted" {
  description = "Mã hóa ổ gốc. Máy tạo tay có thể chưa mã hóa: đổi giá trị này buộc thay máy, nên import.sh đặt theo máy thật"
  type        = bool
  default     = true
}

variable "key_name" {
  description = "Tên key pair EC2 đã có (tạo trên Console, file .pem giữ ở máy mình)"
  type        = string
}

variable "admin_cidrs" {
  description = "IP được SSH (cổng 22), dạng [\"1.2.3.4/32\"]. Không để 0.0.0.0/0"
  type        = list(string)

  validation {
    condition     = !contains(var.admin_cidrs, "0.0.0.0/0")
    error_message = "Không mở SSH cho mọi nơi."
  }
}

variable "backup_bucket_name" {
  description = "Tên bucket S3 nhận backup DB (phải duy nhất toàn cầu), ví dụ insecurebanking-backup-<account id>"
  type        = string
}

variable "backup_retention_days" {
  description = "Số ngày giữ bản backup trên S3"
  type        = number
  default     = 7
}

variable "ssm_prefix" {
  description = "Tiền tố tham số secret trong SSM, khớp SSM_PREFIX trong .env (infra/secrets.sh)"
  type        = string
  default     = "/banking/prod"
}

variable "repo_url" {
  description = "Repo user_data clone về khi dựng máy mới"
  type        = string
  default     = "https://github.com/LeQuangMien10/CloudApplicationDevelopment.git"
}

variable "budget_limit_usd" {
  description = "Ngân sách tháng (USD). SRS: dưới 30 USD/tháng khi chạy demo"
  type        = number
  default     = 30
}

variable "budget_emails" {
  description = "Email nhận cảnh báo ngân sách. Để trống thì không tạo budget (tài khoản do tổ chức quản lý có thể không có quyền Budgets)"
  type        = list(string)
  default     = []
}
