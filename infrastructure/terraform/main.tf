terraform {
  required_version = ">= 1.7"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.70"
    }
  }
}

provider "aws" {
  region = var.aws_region
}

variable "aws_region" {
  default = "us-east-1"
}

variable "user_id" {
  description = "LogicBridge user ID — used to namespace S3 prefixes"
  type        = string
}

# ── S3 Handoff Bucket ────────────────────────────────────────────────────────

resource "aws_s3_bucket" "handoff" {
  bucket_prefix = "logicbridge-handoff-"
  force_destroy = true

  tags = { Project = "LogicBridge", Component = "Bridge" }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "handoff" {
  bucket = aws_s3_bucket.handoff.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "handoff" {
  bucket = aws_s3_bucket.handoff.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_public_access_block" "handoff" {
  bucket                  = aws_s3_bucket.handoff.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Lifecycle: auto-delete handoff objects older than 7 days
resource "aws_s3_bucket_lifecycle_configuration" "handoff" {
  bucket = aws_s3_bucket.handoff.id
  rule {
    id     = "expire-old-handoffs"
    status = "Enabled"
    filter { prefix = "handoffs/" }
    expiration { days = 7 }
  }
}

# ── IAM Role for EC2 ─────────────────────────────────────────────────────────

data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals { type = "Service"; identifiers = ["ec2.amazonaws.com"] }
  }
}

resource "aws_iam_role" "agent_vm" {
  name               = "logicbridge-agent-vm"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

# Least-privilege: read/write own handoff prefix only
data "aws_iam_policy_document" "s3_handoff" {
  statement {
    sid     = "HandoffReadWrite"
    actions = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = [
      "${aws_s3_bucket.handoff.arn}/handoffs/${var.user_id}/*"
    ]
  }
  statement {
    sid       = "ListBucket"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.handoff.arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["handoffs/${var.user_id}/*"]
    }
  }
}

resource "aws_iam_role_policy" "s3_handoff" {
  name   = "logicbridge-s3-handoff"
  role   = aws_iam_role.agent_vm.id
  policy = data.aws_iam_policy_document.s3_handoff.json
}

resource "aws_iam_instance_profile" "agent_vm" {
  name = "logicbridge-agent-vm"
  role = aws_iam_role.agent_vm.name
}

# ── Security Group ───────────────────────────────────────────────────────────

resource "aws_security_group" "agent_vm" {
  name        = "logicbridge-agent-vm"
  description = "LogicBridge Cloud Agent — HTTPS inbound only"

  ingress {
    description = "HTTPS from user's IP"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"] # Narrow to your IP in production
  }
  egress {
    description = "All outbound (for Qdrant Cloud, npm, AWS APIs)"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

# ── EC2 Spot Instance ────────────────────────────────────────────────────────

data "aws_ami" "amazon_linux_2023" {
  most_recent = true
  owners      = ["amazon"]
  filter {
    name   = "name"
    values = ["al2023-ami-*-x86_64"]
  }
}

resource "aws_spot_instance_request" "agent_vm" {
  ami                    = data.aws_ami.amazon_linux_2023.id
  instance_type          = "t3.medium"
  spot_type              = "one-time"
  wait_for_fulfillment   = true
  iam_instance_profile   = aws_iam_instance_profile.agent_vm.name
  vpc_security_group_ids = [aws_security_group.agent_vm.id]

  user_data = base64encode(templatefile("${path.module}/user-data.sh", {
    s3_bucket  = aws_s3_bucket.handoff.bucket
    aws_region = var.aws_region
  }))

  tags = { Project = "LogicBridge", Component = "Bridge" }
}

output "handoff_bucket_name" {
  value = aws_s3_bucket.handoff.bucket
}

output "agent_vm_public_ip" {
  value = aws_spot_instance_request.agent_vm.public_ip
}
