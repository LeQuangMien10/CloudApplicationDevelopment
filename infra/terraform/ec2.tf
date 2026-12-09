# Ubuntu 24.04 mới nhất của Canonical
data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"]

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }
}

resource "aws_instance" "app" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.instance_type
  key_name               = var.key_name
  vpc_security_group_ids = [aws_security_group.web.id]
  iam_instance_profile   = aws_iam_instance_profile.ec2.name

  # Bắt buộc IMDSv2: chặn SSRF lấy credential của IAM role qua metadata
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 2 # container trong Docker vẫn gọi được metadata (aws CLI chạy trên host)
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = var.root_volume_gb
    encrypted   = var.root_volume_encrypted
  }

  # Chỉ chạy lần đầu khi tạo máy: cài Docker, aws CLI, clone repo. Không tự deploy vì cần .env
  user_data = templatefile("${path.module}/user_data.sh.tftpl", {
    repo_url   = var.repo_url
    ssm_prefix = var.ssm_prefix
  })

  lifecycle {
    # AMI mới ra hằng tháng và user_data chỉ dùng lúc tạo: không thay máy (mất dữ liệu) vì hai thứ này.
    # Máy import từ bản tạo tay cũng không bị thay.
    ignore_changes = [ami, user_data]
  }

  tags = { Name = "${var.project}-app" }
}

# IP cố định: domain DuckDNS trỏ vào đây, stop/start máy không đổi IP
resource "aws_eip" "app" {
  domain = "vpc"
  tags   = { Name = "${var.project}-eip" }
}

resource "aws_eip_association" "app" {
  instance_id   = aws_instance.app.id
  allocation_id = aws_eip.app.id
}
