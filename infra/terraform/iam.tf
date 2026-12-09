data "aws_caller_identity" "current" {}

# ---- Role của EC2: đọc secret trong SSM, ghi/đọc backup trên S3. Không lưu access key trên máy ----
data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "ec2" {
  # Tên giữ như role tạo tay (infra/README.md mục Backup) để import được
  name               = "${var.project}-ec2-backup"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

data "aws_iam_policy_document" "ec2" {
  statement {
    sid       = "BackupObjects"
    actions   = ["s3:PutObject", "s3:GetObject"]
    resources = ["${aws_s3_bucket.backup.arn}/*"]
  }
  statement {
    sid       = "BackupList"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.backup.arn]
  }
  # Chỉ đọc, chỉ dưới tiền tố của app. Ghi secret làm từ máy quản trị (infra/secrets.sh push)
  statement {
    sid     = "ReadSecrets"
    actions = ["ssm:GetParametersByPath", "ssm:GetParameter", "ssm:GetParameters"]
    resources = [
      "arn:aws:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:parameter${var.ssm_prefix}",
      "arn:aws:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:parameter${var.ssm_prefix}/*",
    ]
  }
}

resource "aws_iam_role_policy" "ec2" {
  # Trùng tên inline policy tạo tay khi bật SSM (infra/README.md mục Secret) để import được
  name   = "${var.project}-ec2-ssm"
  role   = aws_iam_role.ec2.id
  policy = data.aws_iam_policy_document.ec2.json
}

resource "aws_iam_instance_profile" "ec2" {
  name = aws_iam_role.ec2.name
  role = aws_iam_role.ec2.name
}

# ---- IAM user của GitHub Actions (deploy.yml): chỉ thêm/xóa rule trên đúng security group ----
# Access key tạo tay trên Console rồi dán vào GitHub secrets: tạo bằng Terraform thì key nằm trong state.
resource "aws_iam_user" "github_deploy" {
  name = "github-deploy"
}

data "aws_iam_policy_document" "github_deploy" {
  statement {
    actions = ["ec2:AuthorizeSecurityGroupIngress", "ec2:RevokeSecurityGroupIngress"]
    resources = [
      "arn:aws:ec2:${var.region}:${data.aws_caller_identity.current.account_id}:security-group/${aws_security_group.web.id}",
    ]
  }
}

resource "aws_iam_user_policy" "github_deploy" {
  name   = "github-deploy-sg"
  user   = aws_iam_user.github_deploy.name
  policy = data.aws_iam_policy_document.github_deploy.json
}
