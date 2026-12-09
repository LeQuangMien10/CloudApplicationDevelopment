terraform {
  required_version = ">= 1.6"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # State để ở máy người chạy (terraform.tfstate, đã có trong .gitignore). Nhóm một người apply nên
  # chưa cần backend S3 + khóa DynamoDB. Muốn dùng chung: tạo bucket rồi bỏ comment khối dưới.
  # backend "s3" {
  #   bucket       = "insecurebanking-tfstate-<account id>"
  #   key          = "prod/terraform.tfstate"
  #   region       = "ap-southeast-2"
  #   use_lockfile = true
  # }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = var.project
      ManagedBy = "terraform"
    }
  }
}
