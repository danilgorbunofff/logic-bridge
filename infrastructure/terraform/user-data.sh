#!/bin/bash
set -euo pipefail

# ── Install Node.js 22 (LTS) ──────────────────────────────────────────────────
curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
dnf install -y nodejs

# ── Install pnpm ──────────────────────────────────────────────────────────────
npm install -g pnpm

# ── AWS region config (injected by Terraform templatefile) ───────────────────
export AWS_DEFAULT_REGION="${aws_region}"
export HANDOFF_S3_BUCKET="${s3_bucket}"

# ── Fetch the latest MCP server build from S3 ────────────────────────────────
# In production: replace with actual artifact URL or CodeDeploy
mkdir -p /opt/logicbridge
cd /opt/logicbridge
aws s3 cp "s3://${s3_bucket}/artifacts/mcp-server-latest.tar.gz" . --region "${aws_region}"
tar -xzf mcp-server-latest.tar.gz

# ── Install dependencies ──────────────────────────────────────────────────────
pnpm install --prod

# ── Start the MCP server in cloud/resume mode ─────────────────────────────────
# CLOUD_MODE=1 tells index.ts to start in HTTP+SSE transport instead of stdio
CLOUD_MODE=1 \
AWS_REGION="${aws_region}" \
HANDOFF_S3_BUCKET="${s3_bucket}" \
QDRANT_LOCAL_URL="http://localhost:6333" \
node dist/index.js &

echo "LogicBridge MCP Server started in cloud mode"
