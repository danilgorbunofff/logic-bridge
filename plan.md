# Plan: Claude Core — Agentic Middleware Suite

## Stack Decisions
- Language: TypeScript (Node.js 18+)
- MCP SDK: @modelcontextprotocol/sdk v1.29.0 + zod v3.25+
- Vector DB: @qdrant/js-client-rest v1.17.0 + Qdrant Docker local / Qdrant Cloud
- Embeddings: @huggingface/transformers (Xenova/all-MiniLM-L6-v2, 384-dim, fully offline)
- Desktop: Electron + React (pnpm workspace monorepo)
- Cloud: AWS (EC2 Spot + S3) via AWS SDK v3 + Terraform
- Monorepo: pnpm workspaces + Turborepo
- First milestone: The Brain (MCP Server + Hierarchical Memory)

## Directory Structure
```
LogicBridge/
├── packages/
│   ├── mcp-server/           # The Brain
│   │   └── src/
│   │       ├── index.ts
│   │       ├── memory/
│   │       │   ├── L1Cache.ts
│   │       │   ├── L2ProjectMemory.ts
│   │       │   ├── L3GlobalKnowledge.ts
│   │       │   ├── MemoryOrchestrator.ts
│   │       │   └── embedder.ts
│   │       ├── tools/
│   │       │   ├── memory-tools.ts
│   │       │   ├── project-tools.ts
│   │       │   └── handoff-tools.ts
│   │       ├── security/
│   │       │   ├── PermissionGate.ts
│   │       │   └── AuditLogger.ts
│   │       └── accessibility/
│   │           └── WcagAuditor.ts
│   ├── desktop-app/          # The Guard
│   │   └── src/
│   │       ├── main/
│   │       │   ├── index.ts
│   │       │   ├── TrayManager.ts
│   │       │   ├── SandboxManager.ts
│   │       │   └── PermissionBroker.ts
│   │       └── renderer/
│   │           ├── App.tsx
│   │           ├── PermissionDialog.tsx
│   │           └── LogViewer.tsx
│   ├── web-dashboard/        # Management Layer
│   │   └── src/
│   │       ├── pages/
│   │       │   ├── DigitalBrain.tsx
│   │       │   ├── AuditLogs.tsx
│   │       │   └── Analytics.tsx
│   │       └── api/
│   └── shared/               # Cross-package types + crypto
│       └── src/
│           ├── types.ts
│           └── crypto.ts
├── infrastructure/
│   ├── docker-compose.yml    # Qdrant + Redis
│   └── terraform/main.tf     # AWS EC2/S3
├── pnpm-workspace.yaml
└── turbo.json
```

## Phase 1: Monorepo Scaffold + Shared Types (no blockers)
1. Init pnpm workspace with turbo.json, root package.json, pnpm-workspace.yaml
2. Create packages/shared: MemoryEntry, MemoryTier, PermissionToken, AuditEvent, RecallContext types
3. Add crypto.ts: Ed25519 sign/verify using Node.js Web Crypto API (no external libs)
4. Create packages/mcp-server: tsconfig, package.json with deps

## Phase 2: The Brain — Hierarchical Memory System (first milestone)
Steps 5-12, depends on Phase 1.
5. embedder.ts: singleton pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2'), returns Float32Array
6. L1Cache.ts: LRU Map (lru-cache npm), keyed by sessionId, TTL = session lifetime. Methods: get(key), set(key, val), clear(sessionId)
7. L2ProjectMemory.ts: QdrantClient pointing to http://localhost:6333, collection naming = l2_project_{projectId}, upsert/search with payload filter {tier:'L2', projectId}
8. L3GlobalKnowledge.ts: QdrantClient pointing to Qdrant Cloud URL + apiKey, collection = l3_global_{userId}, privacy-silo by userId filter
9. MemoryOrchestrator.ts: 
   - recall(query, context): L1→L2→L3 cascade, promotes results upward
   - remember(content, tier, metadata): immediate L1, async L2/L3
   - forget(id): deletes from all tiers
10. docker-compose.yml: qdrant/qdrant:latest on port 6333 with volume mount
11. memory-tools.ts: Register 3 MCP tools: memory_recall, memory_remember, memory_forget via McpServer.addTool() with zod schemas
12. project-tools.ts: project_index (chunk dir, embed, upsert to L2), project_get_context (semantic search, return top-k chunks)
13. index.ts: McpServer instance, StdioServerTransport, register all tools, connect()

## Phase 3: The Guard — Zero-Trust Desktop Sandbox
14. packages/desktop-app: Electron + React + Vite setup, package.json
15. PermissionBroker.ts: generate Ed25519 keypair on first run (stored in OS keychain via keytar), sign PermissionToken JWTs, verify tokens from MCP server
16. SandboxManager.ts: override Electron net module, block all outbound requests unless PermissionToken present and valid, maintain whitelist.json
17. TrayManager.ts: systray icon (nativeImage), context menu (Open Dashboard, Audit Log, Exit)
18. AuditLogger.ts: append JSONL to ~/.logicbridge/audit.log, human-readable fields: timestamp, agentId, action, resource, decision, tokenId
19. PermissionGate.ts (in mcp-server): validate Ed25519 token on every tool call that touches file/network
20. renderer/PermissionDialog.tsx: modal shown via Electron IPC when agent requests a sensitive action (ALLOW/DENY buttons, resource preview)
21. renderer/LogViewer.tsx: virtualized list of AuditEvents from audit.log (read via IPC)

## Phase 4: The Moat — WCAG Accessibility Agent
22. WcagAuditor.ts: use axe-core npm package, run axe.run() in jsdom, filter for wcag2a/wcag2aa rules, return violations with impact + remediation hints
23. wcag_audit MCP tool: accepts {html: string}, returns {violations: WcagViolation[], passCount, timestamp}

## Phase 5: The Bridge — Persistent Handoff
24. HandoffSerializer.ts: onBeforeSuspend (Electron powerMonitor), serialize L1 cache + active MCP session state → JSON, encrypt AES-256-GCM (key from user's KMS or local key), upload to S3
25. handoff-tools.ts: handoff_serialize, handoff_resume MCP tools
26. infrastructure/terraform/main.tf: S3 bucket (SSE-S3), EC2 Spot t3.medium instance, IAM role (least-privilege: S3 read/write only), user data script to install Node + pull state + resume MCP server
27. ResumeAgent.ts: download from S3, decrypt, restore L1 cache, reconnect MCP session

## Phase 6: Web Dashboard
28. packages/web-dashboard: Next.js 15 app
29. DigitalBrain.tsx: CRUD UI for L3 global memory entries (call MemoryOrchestrator L3 API)
30. AuditLogs.tsx: paginated table of AuditEvents from audit.log (REST endpoint)
31. Analytics.tsx: token-savings counter (track L2/L3 cache hit rate vs full-context sends), estimated cost delta

## Verification
1. Run MCP server via `npx @modelcontextprotocol/inspector` and call memory_recall with a test query
2. Start Qdrant via docker-compose, upsert 10 test vectors, verify semantic search returns top-3 results
3. project_index a real TypeScript directory, then recall "authentication logic" — verify relevant files returned
4. Desktop app: trigger a file-write tool call without a permission token → verify BLOCKED in audit.log
5. Trigger a file-write with a valid user-signed token → verify ALLOWED
6. wcag_audit with intentionally failing HTML (low contrast <div>) → verify violation reported
7. Trigger OS sleep simulation → verify state serialized to S3 → spin up EC2 → verify resume restores session
8. E2E: plug mcp-server into Claude.ai as a custom MCP server, ask Claude a project-specific question → verify L2 memory injected

## Decisions & Scope
- INCLUDED: MCP server (all 4 pillars), Electron tray app, Next.js dashboard, Terraform infra, docker-compose dev env
- EXCLUDED: billing/subscription system, OAuth login (API key auth for v1), mobile app, Windows-specific tray differences (handled by Electron abstraction)
- Embeddings are fully LOCAL (Xenova/all-MiniLM-L6-v2) — no OpenAI API required for L1/L2
- L3 sync uses Qdrant Cloud (requires user to provide their own Qdrant Cloud API key in settings)
- Permission tokens use Ed25519 (Web Crypto, no external crypto libs) — stored in OS keychain via `keytar`
- MCP transport: stdio for local Claude Code integration, HTTP+SSE for remote/dashboard use
