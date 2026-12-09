# Dùng VPC mặc định của vùng: một máy, không cần subnet riêng (ADR 006)
data "aws_vpc" "default" {
  default = true
}

resource "aws_security_group" "web" {
  name        = "${var.project}-web"
  description = "Banking EC2: SSH cho IP quan tri, HTTP/HTTPS cho moi noi"
  vpc_id      = data.aws_vpc.default.id

  # Rule tạm của GitHub Actions (deploy.yml thêm rồi xóa cổng 22 cho IP runner) không nằm ở đây.
  # Dùng rule rời (aws_vpc_security_group_ingress_rule) để Terraform không xóa rule tạm đó.
  tags = { Name = "${var.project}-web" }

  # SG tạo tay có tên/mô tả khác; đổi tên buộc tạo SG mới nên bỏ qua khi import
  lifecycle {
    ignore_changes = [name, description]
  }
}

resource "aws_vpc_security_group_ingress_rule" "ssh" {
  for_each          = toset(var.admin_cidrs)
  security_group_id = aws_security_group.web.id
  description       = "SSH quan tri"
  ip_protocol       = "tcp"
  from_port         = 22
  to_port           = 22
  cidr_ipv4         = each.value
}

# Cổng 80 phải mở để Let's Encrypt xác minh domain, Caddy chuyển sang HTTPS
resource "aws_vpc_security_group_ingress_rule" "http" {
  security_group_id = aws_security_group.web.id
  description       = "HTTP (Let's Encrypt, chuyen sang HTTPS)"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "https" {
  security_group_id = aws_security_group.web.id
  description       = "HTTPS"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "http3" {
  security_group_id = aws_security_group.web.id
  description       = "HTTP/3 (QUIC)"
  ip_protocol       = "udp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.web.id
  description       = "Ra Internet (apt, docker pull, git, S3, SSM)"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}
