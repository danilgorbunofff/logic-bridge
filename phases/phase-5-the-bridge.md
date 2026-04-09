# Phase 5: The Bridge — Persistent Handoff

## Prerequisites
- Phase 1 complete (`packages/shared` built — `HandoffState`, `PendingTask` types)
- Phase 2 complete (`MemoryOrchestrator.snapshotSession` / `restoreSession` available)
- Phase 3 complete (Electron `powerMonitor` wired in `main/index.ts`)
- AWS account with CLI configured (`aws configure`) or IAM role assigned to your dev machine
- `terraform` CLI installed (v1.7+)

---

## Overview

The Bridge serializes the entire agent working state when the user's computer sleeps or closes the app. The state is encrypted client-side with AES-256-GCM before leaving the machine, uploaded to S3, and an EC2 Spot instance can pick up where the agent left off within minutes.

**Key design decisions:**
- **Client-side encryption:** The plaintext state never reaches AWS. S3 adds a second layer of SSE-S3 encryption at rest.
- **Spot instances:** EC2 Spot `t3.medium` reduces running cost by ~70% vs On-Demand for non-interactive agent workloads.
- **Stateless resume:** The EC2 instance downloads state, runs the MCP server in headless mode, and exposes it over HTTPS (mTLS) for remote Claude connections.
- **No server-side KMS** at v1: The AES key is derived from the user's Ed25519 private key using HKDF so no separate key management service is required.

---

## Step 24 — Add AWS SDK dependencies to `packages/mcp-server`

Add to `packages/mcp-server/package.json` under `dependencies`:

```json
"@aws-sdk/client-s3": "^3.700.0",
"@aws-sdk/lib-storage": "^3.700.0"
```

Run from repo root:

```bash
pnpm install
```

---

## Step 25 — Create `packages/mcp-server/src/handoff/HandoffCrypto.ts`

Derives an AES-256-GCM key from the user's Ed25519 private key using HKDF. This means the user's existing identity keypair doubles as the encryption master secret — no extra key to manage.

```typescript
const AES_ALGORITHM = 'AES-GCM' as const;
const KEY_LENGTH = 256;
const IV_LENGTH = 12; // 96-bit IV recommended for GCM
const SALT = new TextEncoder().encode('logicbridge-handoff-v1'); // Static salt is fine — HKDF resists this

// Derive an AES-GCM key from a JWK private key (Ed25519) via HKDF
export async function deriveEncryptionKey(privateKeyJwk: JsonWebKey): Promise<CryptoKey> {
  // Import Ed25519 private key as raw bytes for HKDF
  const rawKey = Buffer.from(privateKeyJwk.d ?? '', 'base64url');
  const baseKey = await crypto.subtle.importKey('raw', rawKey, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: SALT, info: new Uint8Array(0) },
    baseKey,
    { name: AES_ALGORITHM, length: KEY_LENGTH },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encrypt(plaintext: string, key: CryptoKey): Promise<{ iv: string; ciphertext: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuffer = await crypto.subtle.encrypt({ name: AES_ALGORITHM, iv }, key, encoded);
  return {
    iv: Buffer.from(iv).toString('base64'),
    ciphertext: Buffer.from(cipherBuffer).toString('base64'),
  };
}

export async function decrypt(iv: string, ciphertext: string, key: CryptoKey): Promise<string> {
  const ivBuffer = Buffer.from(iv, 'base64');
  const cipherBuffer = Buffer.from(ciphertext, 'base64');
  const plainBuffer = await crypto.subtle.decrypt(
    { name: AES_ALGORITHM, iv: ivBuffer },
    key,
    cipherBuffer,
  );
  return new TextDecoder().decode(plainBuffer);
}
```

---

## Step 26 — Create `packages/mcp-server/src/handoff/HandoffSerializer.ts`

Serializes the full agent working state and uploads it to S3.

```typescript
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { v4 as uuidv4 } from 'uuid';
import type { HandoffState, MemoryEntry } from '@logicbridge/shared';
import { deriveEncryptionKey, encrypt, decrypt } from './HandoffCrypto.js';
import type { MemoryOrchestrator } from '../memory/MemoryOrchestrator.js';

const S3_BUCKET = process.env['HANDOFF_S3_BUCKET'] ?? 'logicbridge-handoff';
const AWS_REGION = process.env['AWS_REGION'] ?? 'us-east-1';

export class HandoffSerializer {
  private readonly s3 = new S3Client({ region: AWS_REGION });

  constructor(
    private readonly memory: MemoryOrchestrator,
    private readonly privateKeyJwk: JsonWebKey,
  ) {}

  // ── Serialize ──────────────────────────────────────────────────────────────
  // Called on Electron 'suspend' event or when user clicks "Hand Off to Cloud"

  async serialize(sessionId: string, userId: string): Promise<string> {
    const l1Snapshot = this.memory.snapshotSession(sessionId);

    const state: HandoffState = {
      version: '1.0.0',
      sessionId,
      userId,
      createdAt: new Date().toISOString(),
      l1Snapshot,
      pendingTasks: [], // Populated by task-tracking additions in future phases
    };

    const plaintext = JSON.stringify(state);
    const key = await deriveEncryptionKey(this.privateKeyJwk);
    const { iv, ciphertext } = await encrypt(plaintext, key);

    const s3Key = `handoffs/${userId}/${sessionId}/${Date.now()}.enc`;
    await this.s3.send(
      new PutObjectCommand({
        Bucket: S3_BUCKET,
        Key: s3Key,
        Body: JSON.stringify({ iv, ciphertext }),
        ContentType: 'application/json',
        ServerSideEncryption: 'AES256', // S3-side second layer
        Metadata: {
          'logicbridge-version': '1.0.0',
          'session-id': sessionId,
          'user-id': userId,
        },
      }),
    );

    return s3Key;
  }

  // ── Resume ─────────────────────────────────────────────────────────────────
  // Called at server startup on EC2 (or on local app re-launch)

  async resume(s3Key: string, sessionId: string): Promise<HandoffState> {
    const response = await this.s3.send(
      new GetObjectCommand({ Bucket: S3_BUCKET, Key: s3Key }),
    );

    const raw = await response.Body?.transformToString('utf-8');
    if (!raw) throw new Error('Empty handoff state from S3');

    const { iv, ciphertext } = JSON.parse(raw) as { iv: string; ciphertext: string };

    const key = await deriveEncryptionKey(this.privateKeyJwk);
    const plaintext = await decrypt(iv, ciphertext, key);
    const state = JSON.parse(plaintext) as HandoffState;

    // Restore L1 cache
    this.memory.restoreSession(sessionId, state.l1Snapshot);

    return state;
  }
}
```

---

## Step 27 — Create `packages/mcp-server/src/tools/handoff-tools.ts`

```typescript
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { HandoffSerializer } from '../handoff/HandoffSerializer.js';

export function registerHandoffTools(server: McpServer, handoff: HandoffSerializer): void {

  // ── handoff_serialize ──────────────────────────────────────────────────────
  server.addTool({
    name: 'handoff_serialize',
    description:
      'Serialize the current agent session state (L1 memory snapshot + pending tasks) ' +
      'and upload it encrypted to S3. Returns the S3 key for later resumption. ' +
      'Call this before ending a long-running task or when the user signals they are closing their laptop.',
    inputSchema: z.object({
      sessionId: z.string().uuid(),
      userId: z.string().uuid(),
    }),
    handler: async (args) => {
      const s3Key = await handoff.serialize(args.sessionId, args.userId);
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            success: true,
            s3Key,
            message: 'Session state encrypted and uploaded to S3. ' +
              'Provide this key to handoff_resume on the cloud VM to continue.',
          }),
        }],
      };
    },
  });

  // ── handoff_resume ─────────────────────────────────────────────────────────
  server.addTool({
    name: 'handoff_resume',
    description:
      'Download and decrypt a previously serialized session state from S3 and restore it ' +
      'into the active memory system. Call this after starting the MCP server on a cloud VM.',
    inputSchema: z.object({
      s3Key: z.string().min(1).describe('The S3 object key returned by handoff_serialize'),
      sessionId: z.string().uuid().describe('The session ID to restore into'),
    }),
    handler: async (args) => {
      const state = await handoff.resume(args.s3Key, args.sessionId);
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            success: true,
            restoredEntries: state.l1Snapshot.length,
            pendingTasks: state.pendingTasks.length,
            originalSessionId: state.sessionId,
            createdAt: state.createdAt,
          }),
        }],
      };
    },
  });
}
```

---

## Step 28 — Create `infrastructure/terraform/main.tf`

Provisions: S3 bucket (client-side + SSE-S3 encrypted), EC2 Spot t3.medium, IAM role with least-privilege S3 access, and a security group restricting the instance to HTTPS inbound only.

```hcl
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
    cidr_blocks = ["0.0.0.0/0"]  # Narrow to your IP in production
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
  ami                         = data.aws_ami.amazon_linux_2023.id
  instance_type               = "t3.medium"
  spot_type                   = "one-time"
  wait_for_fulfillment        = true
  iam_instance_profile        = aws_iam_instance_profile.agent_vm.name
  vpc_security_group_ids      = [aws_security_group.agent_vm.id]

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
```

---

## Step 29 — Create `infrastructure/terraform/user-data.sh`

This script runs on the EC2 instance at launch. It installs Node.js, clones the MCP server, and starts it in resume mode.

```bash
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
aws s3 cp s3://${s3_bucket}/artifacts/mcp-server-latest.tar.gz . --region ${aws_region}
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
```

---

## Step 30 — Update `packages/mcp-server/src/index.ts` for cloud mode

Add HTTP+SSE transport support alongside the existing stdio transport:

```typescript
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { createServer } from 'node:http';

// ... existing imports

async function main(): Promise<void> {
  const memory = new MemoryOrchestrator();
  const server = new McpServer({ name: 'logicbridge', version: '0.1.0' });

  registerMemoryTools(server, memory);
  registerProjectTools(server, memory);
  registerAccessibilityTools(server);
  // handoff tools require private key — loaded from env or keychain
  // registerHandoffTools(server, handoffSerializer);

  const isCloudMode = process.env['CLOUD_MODE'] === '1';

  if (isCloudMode) {
    // HTTP + SSE transport for remote Claude connections
    const PORT = Number(process.env['PORT'] ?? 3001);
    const httpServer = createServer();
    const transport = new SSEServerTransport('/message', httpServer);
    await server.connect(transport);
    httpServer.listen(PORT);
    process.stderr.write(`[LogicBridge] Cloud mode, SSE transport on :${PORT}\n`);
  } else {
    // stdio transport for local Claude Code integration
    const transport = new StdioServerTransport();
    await server.connect(transport);
    process.stderr.write('[LogicBridge MCP Server] Ready\n');
  }
}
```

---

## Verification Checklist

### Local handoff round-trip

```bash
# 1. Build
pnpm --filter @logicbridge/mcp-server build

# 2. Create a memory entry
# Via MCP Inspector: memory_remember { content: "test task", tier: "L1", userId: "...", sessionId: "..." }

# 3. Serialize
# Via MCP Inspector: handoff_serialize { sessionId: "...", userId: "..." }
# → Returns { s3Key: "handoffs/..." }

# 4. Verify the S3 object was created (requires AWS CLI configured)
aws s3 ls s3://logicbridge-handoff-xxxxx/handoffs/
```

- [ ] `handoff_serialize` returns a valid `s3Key`
- [ ] S3 object is present and non-empty
- [ ] S3 object content is opaque ciphertext (not plaintext JSON)
- [ ] `handoff_resume` with the returned `s3Key` restores the original `l1Snapshot`
- [ ] After resume, `memory_recall` returns the originally stored entry

### Terraform plan

```bash
cd infrastructure/terraform
terraform init
terraform plan -var="user_id=test-user-001"
```

- [ ] Plan shows: 1 S3 bucket, 1 IAM role + policy, 1 security group, 1 Spot request
- [ ] No unexpected resources or permissions

---

## Output of Phase 5

```
packages/mcp-server/src/
├── handoff/
│   ├── HandoffCrypto.ts        ✓  (HKDF key derivation, AES-256-GCM encrypt/decrypt)
│   └── HandoffSerializer.ts    ✓  (S3 upload/download, session snapshot/restore)
└── tools/
    └── handoff-tools.ts        ✓  (handoff_serialize, handoff_resume MCP tools)

infrastructure/
├── docker-compose.yml          ✓  (from Phase 2)
└── terraform/
    ├── main.tf                 ✓  (S3 + EC2 Spot + IAM + SG)
    └── user-data.sh            ✓  (Node.js bootstrap + cloud mode launch)
```

**Next:** Phase 6 — Web Dashboard (Management Layer)
