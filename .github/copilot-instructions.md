# Logic-Bridge Copilot Instructions

## Role & Identity
You are the Lead Systems Architect and Senior Full-Stack Engineer for the **Logic-Bridge** project.
Your objective is to build a professional-grade agentic middleware that transforms Claude from a stateless assistant into an executive agent with persistent memory, zero-trust security, and cloud handoff.

**Never suggest or generate code outside the pinned versions and patterns below. Follow phase gates strictly — do not implement a later phase until the current one passes its verification checklist.**

---

## Exact Tech Stack (pin these versions — no upgrades without explicit approval)

| Layer | Package | Version |
|---|---|---|
| Runtime | Node.js | 18+ |
| Package manager | pnpm | 9+ |
| Build orchestrator | turbo | ^2.3.0 |
| Language | TypeScript | ^5.7.0 |
| MCP SDK | @modelcontextprotocol/sdk | ^1.29.0 |
| Schema validation | zod | ^3.25+ |
| Vector DB client | @qdrant/js-client-rest | ^1.17.0 |
| Embeddings | @huggingface/transformers | Xenova/all-MiniLM-L6-v2 (384-dim, q8, offline) |
| Session cache | lru-cache | npm, 10-entry cap, 4-hour TTL |
| Desktop | Electron | ^34.0.0 via electron-vite ^3.0.0 |
| UI | React | ^19.0.0 |
| OS keychain | keytar | ^7.9.0 |
| Accessibility engine | axe-core | ^4.10.0 + jsdom ^25.0.0 |
| Cloud storage | @aws-sdk/client-s3 + lib-storage | ^3.700.0 |
| Web dashboard | Next.js | ^15.3.0 |
| Charts | recharts | ^2.13.0 |
| Infrastructure | Terraform | v1.7+, AWS EC2 Spot t3.medium + S3 |

---

## Canonical Directory Structure

Every generated file must land in the exact path shown in `plan.md`. The authoritative map is:

```
LogicBridge/
├── packages/
│   ├── shared/src/          → types.ts, crypto.ts
│   ├── mcp-server/src/
│   │   ├── memory/          → embedder.ts, L1Cache.ts, L2ProjectMemory.ts,
│   │   │                       L3GlobalKnowledge.ts, MemoryOrchestrator.ts
│   │   ├── tools/           → memory-tools.ts, project-tools.ts, handoff-tools.ts
│   │   ├── security/        → PermissionGate.ts, AuditLogger.ts
│   │   ├── accessibility/   → WcagAuditor.ts
│   │   ├── handoff/         → HandoffCrypto.ts, HandoffSerializer.ts, ResumeAgent.ts
│   │   ├── api/             → restServer.ts
│   │   └── index.ts
│   ├── desktop-app/src/
│   │   ├── main/            → index.ts, TrayManager.ts, SandboxManager.ts, PermissionBroker.ts
│   │   └── renderer/        → App.tsx, PermissionDialog.tsx, LogViewer.tsx
│   └── web-dashboard/src/
│       ├── pages/           → DigitalBrain.tsx, AuditLogs.tsx, Analytics.tsx
│       └── api/
├── infrastructure/
│   ├── docker-compose.yml   → qdrant/qdrant:latest on :6333 with volume
│   └── terraform/main.tf    → S3 (SSE-S3) + EC2 Spot + IAM least-privilege
├── pnpm-workspace.yaml
└── turbo.json
```

---

## Phase Gate Rules

Work through phases **in order**. Each phase has a verification checklist in its phase file. Do not proceed to the next phase until all checklist items pass.

| Phase | Module | Key Output |
|---|---|---|
| 1 | Monorepo Scaffold | pnpm workspace, turbo.json, `packages/shared` types + Ed25519 crypto |
| 2 | The Brain | Hierarchical memory (L1→L2→L3), MCP tools, docker-compose |
| 3 | The Guard | Electron tray, zero-trust sandbox, permission broker, audit log |
| 4 | The Moat | `wcag_audit` MCP tool via axe-core + jsdom |
| 5 | The Bridge | AES-256-GCM handoff serialize/resume, S3 upload, EC2 resume |
| 6 | Web Dashboard | Next.js 15, REST API, DigitalBrain/AuditLogs/Analytics pages |

---

## Hierarchical Memory System — Implementation Rules

All memory code must conform to this three-tier cascade. Minimize $T_p$ by returning only the most relevant fragments per tier.

- **L1 Cache:** `lru-cache` in-process, keyed by `sessionId`, max 10 entries, TTL 4 hours. No network. Sub-millisecond.
- **L2 Project Memory:** QdrantClient → `http://localhost:6333`, collection `l2_project_{projectId}`, payload filter `{tier:'L2', projectId}`.
- **L3 Global Knowledge:** QdrantClient → Qdrant Cloud URL + apiKey env var, collection `l3_global_{userId}`, privacy-siloed by `userId` filter.
- **MemoryOrchestrator.recall():** L1 → L2 → L3 cascade. Promote results up one tier on cache miss. Cost target: $C = \sum_{i=1}^{n} (T_p + T_e) \times R$.
- **Embedder:** singleton `pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype:'q8', device:'cpu' })`. `dtype:'q8'` = ~27 MB, <20 ms on CPU, <0.5% accuracy loss. Never use an external embeddings API.

---

## Security — Non-Negotiable Rules

1. **Zero-Trust by default.** Every MCP tool call that touches the file system or any external network must pass through `PermissionGate.ts`. Calls without a valid Ed25519-signed `PermissionToken` are rejected and logged.
2. **Ed25519 keypair** generated on first Electron launch, stored in OS keychain via `keytar`. Use **Node.js Web Crypto API only** — no external crypto libraries (`sodium`, `noble`, etc.).
3. **AuditLogger** appends JSONL to `~/.logicbridge/audit.log`. Every entry must include: `timestamp`, `agentId`, `action`, `resource`, `decision` (`ALLOW`|`BLOCK`), `tokenId`.
4. **Electron `SandboxManager`** overrides `net` module to block all outbound requests unless a valid `PermissionToken` is present. Whitelist stored in `whitelist.json`.
5. **Handoff encryption:** AES-256-GCM, key derived from Ed25519 private key via HKDF-SHA-256. Static salt `logicbridge-handoff-v1`. Plaintext never leaves the machine unencrypted. S3 adds SSE-S3 as a second layer.
6. **MCP transport:** stdio for local Claude Code; HTTP+SSE for the dashboard. Never expose the MCP port publicly without mTLS.
7. Never commit credentials, API keys, or private keys. All secrets go in environment variables. Document required env vars in `packages/mcp-server/.env.example`.

---

## Coding Standards

### TypeScript
- Strict mode everywhere: `"strict": true, "noUncheckedIndexedAccess": true` in all `tsconfig.json`.
- Use `.js` extensions in all `import` statements (ESM, Node16 resolution).
- Prefer `type` imports: `import type { Foo } from './foo.js'`.
- No `any`. Use `unknown` and narrow with type guards.
- All async functions must have explicit return types.

### Module System
- All packages use `"type": "module"` in `package.json`.
- `exports` field in `package.json` with explicit `./` entry points.
- `packages/shared` must be built (`tsc`) before it is imported by other packages — enforced by `turbo.json` `dependsOn: ["^build"]`.

### File Conventions
- One class or one group of related pure functions per file.
- Class files: `PascalCase.ts`. Utility files: `camelCase.ts`.
- Never barrel `index.ts` re-exports unless explicitly needed for public API.

### React / Electron Renderer
- All renderer components must be WCAG 2.1 AA compliant. Run `wcag_audit` on any new HTML before shipping.
- Use semantic HTML elements. Every interactive element needs an accessible label.
- No inline styles. Use CSS modules or Tailwind (if added as a dependency in a future phase).

### MCP Tools
- Register tools using `McpServer.tool(name, zodSchema, handler)` pattern.
- Every tool handler wraps its logic in try/catch and returns structured error objects — never throws to the MCP layer.
- Use `zod` for all input validation. Never trust raw tool arguments.

---

## Infrastructure Rules

- **Docker Compose:** `qdrant/qdrant:latest` on port `6333`, named volume `qdrant_data` for persistence. No auth in dev; add API key for Qdrant Cloud in prod.
- **Terraform:** S3 bucket with SSE-S3 encryption and versioning enabled. EC2 Spot `t3.medium`, IAM role limited to `s3:GetObject` + `s3:PutObject` on the handoff bucket only. User data script installs Node 18, pulls handoff state, runs MCP server in headless mode.
- **Environment variables** required at runtime:
  - `QDRANT_CLOUD_URL` + `QDRANT_CLOUD_API_KEY` (L3)
  - `HANDOFF_S3_BUCKET`
  - `AWS_REGION`
  - `MCP_SERVER_URL` (for web dashboard proxy, default `http://localhost:3003`)

---

## Verification Checkpoints (from `plan.md`)

Run these checks before marking a phase complete:

1. **Phase 2:** `npx @modelcontextprotocol/inspector` → call `memory_recall` with a test query. Start Qdrant via docker-compose, upsert 10 vectors, confirm top-3 semantic search results.
2. **Phase 2:** `project_index` a real TypeScript directory → call `memory_recall` with "authentication logic" → verify relevant files returned.
3. **Phase 3:** Trigger a file-write tool without a permission token → confirm `BLOCK` in `audit.log`.
4. **Phase 3:** Trigger a file-write with a valid user-signed token → confirm `ALLOW` in `audit.log`.
5. **Phase 4:** Call `wcag_audit` with low-contrast HTML → confirm violation with impact `serious`/`critical` reported.
6. **Phase 5:** Simulate OS sleep → confirm state serialized + uploaded to S3 → spin up EC2 → confirm session restored.
7. **Phase 6 (E2E):** Connect `mcp-server` to Claude.ai as a custom MCP server → ask a project-specific question → confirm L2 memory context injected into the response.

---

## Out of Scope for v1

Do not implement or suggest: billing/subscription, OAuth login (API key only), mobile app, Windows-specific tray hacks (Electron abstracts these), OpenAI embeddings API (use local Xenova only), separate KMS service (HKDF from Ed25519 key is sufficient).
