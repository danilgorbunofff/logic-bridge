# Plan: Logic-Bridge — Make It Work

## Context
All 6 phases are substantively implemented (~80–100% per phase). The work ahead is:
1. Fix 9 known bugs/gaps
2. Align environment/config
3. Build the monorepo cleanly
4. Wire up local dev environment
5. Connect to Claude
6. Verify each phase's checklist
7. Production hardening (EC2/Qdrant Cloud)

---

## Phase A: Fix Bugs (all blocking)

### A1 — Port conflict (restServer vs desktop permission server) [HIGH]
- `packages/mcp-server/src/api/restServer.ts` default port = 3003
- `packages/desktop-app/src/main/index.ts` permission server also = 3003
- Fix: Change `restServer.ts` default to 3001. Update `packages/mcp-server/.env.example` REST_PORT=3001.
- Update `packages/web-dashboard/next.config.ts` and `.env.example` MCP_SERVER_URL to http://localhost:3001.

### A2 — Broken suspend HTTP endpoint [HIGH]
- `packages/desktop-app/src/main/index.ts` powerMonitor.on('suspend') POSTs to http://127.0.0.1:3001/handoff/serialize — this route does not exist in restServer.ts
- Fix: Add POST /handoff/serialize route to restServer.ts that delegates to HandoffSerializer.serialize()

### A3 — MemoryOrchestrator.forget() clears entire session [MEDIUM]
- `packages/mcp-server/src/memory/MemoryOrchestrator.ts` calls l1.clearSession() instead of targeted delete
- Fix: Add L1Cache.delete(sessionId, entryId) method. Update MemoryOrchestrator.forget() to call it.

### A4 — Missing ResumeAgent.ts [MEDIUM]
- `packages/mcp-server/src/handoff/ResumeAgent.ts` does not exist (referenced in canonical structure)
- Fix: Create ResumeAgent.ts as a thin wrapper around HandoffSerializer.resume(), adding CLOUD_MODE startup logic

### A5 — EC2 user-data.sh: Qdrant not running [MEDIUM]
- `infrastructure/terraform/user-data.sh` points to localhost:6333 but never starts Qdrant
- Fix: Either (a) add Docker + docker-compose to user-data.sh to start Qdrant, or (b) set QDRANT_LOCAL_URL to Qdrant Cloud URL in EC2 env. Option B is simpler (L3 already uses Cloud).

### A6 — Hardcoded zero UUIDs in suspend handler [LOW]
- `packages/desktop-app/src/main/index.ts` suspend handler uses 00000000-0000-0000-0000-000000000000 for sessionId/userId
- Fix: Store active sessionId/userId in Electron main process memory when user connects; use stored values in suspend handler

### A7 — pendingTasks always empty [LOW]
- `packages/mcp-server/src/handoff/HandoffSerializer.ts` serializes pendingTasks: []
- Fix: Add a simple in-memory PendingTaskTracker (Map) to MemoryOrchestrator; expose addTask/getTasks; use in serializer

### A8 — CORS hardcoded in restServer [LOW]
- `packages/mcp-server/src/api/restServer.ts` CORS origin = 'http://localhost:3002'
- Fix: Read from env var DASHBOARD_ORIGIN, fallback to 'http://localhost:3002'

### A9 — aria-current missing in nav [LOW]
- `packages/web-dashboard/src/app/layout.tsx` nav links missing aria-current="page"
- Fix: Convert to client component using usePathname() to set aria-current

---

## Phase B: Environment Setup

### B1 — Create .env files from .env.example
- packages/mcp-server/.env (QDRANT_CLOUD_URL, QDRANT_CLOUD_API_KEY, HANDOFF_S3_BUCKET, AWS_REGION, REST_PORT=3001, DASHBOARD_ORIGIN=http://localhost:3002)
- packages/web-dashboard/.env.local (MCP_SERVER_URL=http://localhost:3001)

### B2 — Start Qdrant via docker-compose
- Command: docker-compose -f infrastructure/docker-compose.yml up -d
- Verify: curl http://localhost:6333/healthz

### B3 — AWS credentials (for handoff/S3)
- Configure via AWS CLI (`aws configure`) or env vars AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY
- Create S3 bucket matching HANDOFF_S3_BUCKET env var OR use Terraform to provision

---

## Phase C: Build the Monorepo

### C1 — Install dependencies
- pnpm install (from root)

### C2 — Build shared first (required by turbo dependency chain)
- pnpm --filter @logicbridge/shared build
- Verify: packages/shared/dist/ exists with .js + .d.ts

### C3 — Build all packages
- pnpm build (turbo handles dependency order)
- Expected: shared → mcp-server, desktop-app, web-dashboard all compile

### C4 — Check for TypeScript errors
- pnpm typecheck (across all packages)

---

## Phase D: Run & Connect

### D1 — Run MCP server (for Claude integration)
- cd packages/mcp-server && pnpm dev
- Verify stdio transport is listening (no crash)

### D2 — Run REST API server
- Same process as D1 — restServer.ts is started from mcp-server index.ts
- Verify: curl http://localhost:3001/api/audit → []

### D3 — Run web dashboard
- cd packages/web-dashboard && pnpm dev  (listens on :3002)
- Verify: http://localhost:3002 → redirects to /brain

### D4 — Connect MCP server to Claude Desktop / Claude Code
- Claude Desktop: edit ~/Library/Application Support/Claude/claude_desktop_config.json (macOS) or %APPDATA%\Claude\claude_desktop_config.json (Windows)
- Add entry: { "mcpServers": { "logicbridge": { "command": "node", "args": ["<abs-path>/packages/mcp-server/dist/index.js"] } } }
- Restart Claude Desktop
- Verify: Claude shows LogicBridge tools in tool list

### D5 — Run Electron desktop app
- cd packages/desktop-app && pnpm dev
- Verify: tray icon appears, permission dialog functional

---

## Phase E: Verification Checklist (from plan.md + phase files)

### E1 — Brain (Phase 2)
- Start MCP inspector: npx @modelcontextprotocol/inspector node packages/mcp-server/dist/index.js
- Call memory_remember with a test note
- Call memory_recall with matching query → verify result returned
- Upsert 10 vectors manually via Qdrant API, confirm top-3 semantic search

### E2 — Brain project indexing
- Call project_index with a real TS directory path
- Call memory_recall "authentication logic" → verify relevant file chunks returned

### E3 — Guard (Phase 3)
- Call a memory_remember without a valid permission token → confirm BLOCK in ~/.logicbridge/audit.log
- Issue a valid token via PermissionBroker, retry → confirm ALLOW in audit.log

### E4 — WCAG (Phase 4)
- Call wcag_audit with: <div style="color:#aaa;background:#fff">low contrast</div>
- Verify violation with impact=serious returned

### E5 — Handoff (Phase 5)
- Call handoff_serialize MCP tool manually with a valid sessionId/userId
- Verify S3 object uploaded to HANDOFF_S3_BUCKET/handoffs/{userId}/{sessionId}.enc
- Call handoff_resume with same sessionId/userId → verify L1 cache restored

### E6 — Dashboard E2E (Phase 6)
- With Claude Desktop connected, ask: "Do you have any project memory about authentication?"
- Verify Claude draws from L2/L3 memory in its response

---

## Phase F: Production Hardening

### F1 — Terraform provisioning
- cd infrastructure/terraform && terraform init && terraform plan
- Review IAM least-privilege policy, S3 bucket name, EC2 region
- terraform apply → outputs S3 bucket name + EC2 instance IP
- Update .env with HANDOFF_S3_BUCKET value output

### F2 — EC2 Qdrant fix (A5 above)
- user-data.sh: add Docker install + `docker run -d -p 6333:6333 qdrant/qdrant:v1.17.0` to EC2 startup
- OR: Set QDRANT_CLOUD_URL in EC2 environment → L2 falls back to Cloud

### F3 — Qdrant Cloud setup
- Sign up at cloud.qdrant.io, create a cluster
- Note cluster URL + API key
- Add to mcp-server .env: QDRANT_CLOUD_URL, QDRANT_CLOUD_API_KEY
- Verify L3GlobalKnowledge.ts connects and upserts successfully

### F4 — Security audit
- Verify no credentials in git history: `git log --all --full-history -- "**/*.env"`
- Confirm .gitignore covers .env, dist/, *.key files
- Run `pnpm audit` to check for vulnerable deps

---

## Relevant Files
- packages/mcp-server/src/api/restServer.ts — add /handoff/serialize route, fix port default, fix CORS
- packages/mcp-server/src/memory/L1Cache.ts — add delete(sessionId, entryId) method
- packages/mcp-server/src/memory/MemoryOrchestrator.ts — fix forget() to use targeted L1 delete
- packages/mcp-server/src/handoff/ResumeAgent.ts — create this file (missing)
- packages/desktop-app/src/main/index.ts — fix suspend handler (zero UUIDs, broken endpoint)
- packages/web-dashboard/src/app/layout.tsx — add aria-current
- infrastructure/terraform/user-data.sh — add Qdrant Docker to EC2 startup
- packages/mcp-server/.env.example — align REST_PORT
- packages/web-dashboard/next.config.ts — align MCP_SERVER_URL default

## Decisions
- REST_PORT settled on 3001 (desktop-app permission server stays on 3003, no conflict)
- EC2 Qdrant: use Docker on EC2 (simpler than forcing Qdrant Cloud for L2)
- PendingTaskTracker: in-memory Map in MemoryOrchestrator (no persistence needed for v1)
- aria-current: convert layout.tsx nav to a client component
