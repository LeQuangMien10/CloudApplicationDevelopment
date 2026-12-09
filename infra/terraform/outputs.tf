output "public_ip" {
  description = "Elastic IP: trỏ bản ghi A của domain (DuckDNS) và secret EC2_HOST của GitHub về đây"
  value       = aws_eip.app.public_ip
}

output "instance_id" {
  value = aws_instance.app.id
}

output "security_group_id" {
  description = "Variable EC2_SECURITY_GROUP_ID của GitHub environment production"
  value       = aws_security_group.web.id
}

output "backup_bucket" {
  description = "BACKUP_S3_BUCKET trong .env trên server"
  value       = aws_s3_bucket.backup.bucket
}

output "ssh" {
  value = "ssh -i <key>.pem ubuntu@${aws_eip.app.public_ip}"
}
