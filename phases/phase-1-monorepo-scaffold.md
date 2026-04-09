# Phase 1: Monorepo Scaffold + Shared Types

## Prerequisites
- Node.js 18+ installed (`node -v`)
- pnpm 9+ installed globally (`npm install -g pnpm`)
- Git initialized in `LogicBridge/`

---

## Step 1 — Initialize the root `package.json`

Create `LogicBridge/package.json`:

```json
{
  "name": "logicbridge",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "build": "turbo run build",
    "dev": "turbo run dev",
    "lint": "turbo run lint",
    "typecheck": "turbo run typecheck",
    "clean": "turbo run clean"
  },
  "devDependencies": {
    "turbo": "^2.3.0",
    "typescript": "^5.7.0",
    "@types/node": "^22.0.0"
  },
  "engines": {
    "node": ">=18.0.0",
    "pnpm": ">=9.0.0"
  }
}
```

Run from the repo root:
```bash
pnpm install
```

---

## Step 2 — Create `pnpm-workspace.yaml`

```yaml
packages:
  - "packages/*"
  - "infrastructure"
```

---

## Step 3 — Create `turbo.json`

This defines the build pipeline used by Turborepo. `mcp-server` depends on `shared` being built first.

```json
{
  "$schema": "https://turbo.build/schema.json",
  "globalEnv": ["NODE_ENV"],
  "tasks": {
    "build": {
      "dependsOn": ["^build"],
      "outputs": ["dist/**"]
    },
    "dev": {
      "persistent": true,
      "cache": false
    },
    "typecheck": {
      "dependsOn": ["^build"]
    },
    "lint": {},
    "clean": {
      "cache": false
    }
  }
}
```

---

## Step 4 — Create the root `tsconfig.base.json`

All packages extend this for consistent compiler settings.

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "Node16",
    "moduleResolution": "Node16",
    "lib": ["ES2022"],
    "strict": true,
    "exactOptionalPropertyTypes": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "skipLibCheck": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true
  }
}
```

---

## Step 5 — Scaffold `packages/shared`

Create `packages/shared/package.json`:

```json
{
  "name": "@logicbridge/shared",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "import": "./dist/index.js",
      "types": "./dist/index.d.ts"
    }
  },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "clean": "rimraf dist"
  },
  "devDependencies": {
    "rimraf": "^6.0.0"
  }
}
```

Create `packages/shared/tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist"
  },
  "include": ["src/**/*"]
}
```

---

## Step 6 — Create `packages/shared/src/types.ts`

These are the core domain types shared across every package in the monorepo.

```typescript
// ─── Memory Tiers ────────────────────────────────────────────────────────────

export type MemoryTier = 'L1' | 'L2' | 'L3';

// ─── Memory Entry ────────────────────────────────────────────────────────────

export interface MemoryEntry {
  id: string;                   // UUID v4
  content: string;              // Raw text stored and embedded
  tier: MemoryTier;
  sessionId?: string;           // L1 scope
  projectId?: string;           // L2 scope
  userId: string;               // All tiers — privacy silo key
  tags: string[];
  createdAt: string;            // ISO 8601
  updatedAt: string;
  score?: number;               // Populated on recall (cosine similarity 0–1)
}

// ─── Recall Context ──────────────────────────────────────────────────────────

export interface RecallContext {
  sessionId?: string;
  projectId?: string;
  userId: string;
  topK?: number;                // Default: 5
  minScore?: number;            // Default: 0.7 — filters low-relevance results
  tiers?: MemoryTier[];         // Defaults to ['L1', 'L2', 'L3']
}

// ─── Permission Token ─────────────────────────────────────────────────────────

export type PermissionAction =
  | 'file.read'
  | 'file.write'
  | 'file.delete'
  | 'network.egress'
  | 'process.spawn'
  | 'clipboard.read'
  | 'clipboard.write';

export interface PermissionToken {
  tokenId: string;              // UUID v4
  issuedAt: number;             // Unix timestamp (ms)
  expiresAt: number;            // Unix timestamp (ms), max TTL = 60s
  action: PermissionAction;
  resource: string;             // File path, URL, or process name
  agentId: string;              // Identifies the MCP tool that requested it
  userId: string;
  signature: string;            // Base64url Ed25519 signature over the payload
}

// ─── Audit Event ─────────────────────────────────────────────────────────────

export type AuditDecision = 'ALLOWED' | 'BLOCKED' | 'PENDING';

export interface AuditEvent {
  eventId: string;              // UUID v4
  timestamp: string;            // ISO 8601
  agentId: string;
  userId: string;
  action: PermissionAction;
  resource: string;
  decision: AuditDecision;
  tokenId?: string;             // Present when ALLOWED
  durationMs?: number;          // How long the action took
  error?: string;               // Present when BLOCKED due to error
}

// ─── Handoff State ───────────────────────────────────────────────────────────

export interface HandoffState {
  version: string;              // Semver of the serialization format
  sessionId: string;
  userId: string;
  createdAt: string;
  l1Snapshot: MemoryEntry[];    // Full dump of L1 cache at time of handoff
  pendingTasks: PendingTask[];
}

export interface PendingTask {
  taskId: string;
  toolName: string;
  args: Record<string, unknown>;
  status: 'pending' | 'in-progress';
  createdAt: string;
}

// ─── WCAG ────────────────────────────────────────────────────────────────────

export type WcagImpact = 'minor' | 'moderate' | 'serious' | 'critical';

export interface WcagViolation {
  id: string;                   // axe-core rule ID e.g. "color-contrast"
  description: string;
  impact: WcagImpact;
  wcagCriteria: string[];       // e.g. ["WCAG2AA.Principle1.Guideline1_4.1_4_3"]
  nodes: WcagNode[];
  remediationHint: string;
}

export interface WcagNode {
  html: string;                 // The failing element's HTML
  target: string[];             // CSS selectors
  failureSummary: string;
}
```

---

## Step 7 — Create `packages/shared/src/crypto.ts`

Ed25519 sign/verify using the Node.js built-in Web Crypto API. Zero external dependencies.

```typescript
const ALGORITHM = { name: 'Ed25519' } as const;

// ─── Key Generation ───────────────────────────────────────────────────────────

export async function generateKeyPair(): Promise<{
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
}> {
  const keyPair = await crypto.subtle.generateKey(ALGORITHM, true, [
    'sign',
    'verify',
  ]);
  const [publicKeyJwk, privateKeyJwk] = await Promise.all([
    crypto.subtle.exportKey('jwk', keyPair.publicKey),
    crypto.subtle.exportKey('jwk', keyPair.privateKey),
  ]);
  return { publicKeyJwk, privateKeyJwk };
}

// ─── Signing ──────────────────────────────────────────────────────────────────

export async function sign(
  payload: Record<string, unknown>,
  privateKeyJwk: JsonWebKey,
): Promise<string> {
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    privateKeyJwk,
    ALGORITHM,
    false,
    ['sign'],
  );
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const signature = await crypto.subtle.sign(ALGORITHM, privateKey, data);
  return Buffer.from(signature).toString('base64url');
}

// ─── Verification ─────────────────────────────────────────────────────────────

export async function verify(
  payload: Record<string, unknown>,
  signature: string,
  publicKeyJwk: JsonWebKey,
): Promise<boolean> {
  const publicKey = await crypto.subtle.importKey(
    'jwk',
    publicKeyJwk,
    ALGORITHM,
    false,
    ['verify'],
  );
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const sigBuffer = Buffer.from(signature, 'base64url');
  return crypto.subtle.verify(ALGORITHM, publicKey, sigBuffer, data);
}
```

---

## Step 8 — Create `packages/shared/src/index.ts`

```typescript
export * from './types.js';
export * from './crypto.js';
```

---

## Step 9 — Scaffold `packages/mcp-server`

Create `packages/mcp-server/package.json`:

```json
{
  "name": "@logicbridge/mcp-server",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "dev": "node --watch dist/index.js",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "clean": "rimraf dist"
  },
  "dependencies": {
    "@logicbridge/shared": "workspace:*",
    "@modelcontextprotocol/sdk": "^1.29.0",
    "@qdrant/js-client-rest": "^1.17.0",
    "@huggingface/transformers": "^3.5.0",
    "lru-cache": "^11.0.0",
    "zod": "^3.25.0",
    "uuid": "^11.0.0"
  },
  "devDependencies": {
    "@types/uuid": "^10.0.0",
    "rimraf": "^6.0.0"
  }
}
```

Create `packages/mcp-server/tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist"
  },
  "references": [
    { "path": "../shared" }
  ],
  "include": ["src/**/*"]
}
```

---

## Step 10 — Install all dependencies

From the repo root:

```bash
pnpm install
```

Turborepo resolves workspace references automatically. Verify:

```bash
pnpm --filter @logicbridge/shared build
```

Expected output: `dist/` folder created inside `packages/shared/` with `.js`, `.d.ts`, and `.map` files.

---

## Step 11 — Create root `.gitignore`

```
node_modules/
dist/
*.env
.env.local
.turbo/
*.log
.DS_Store
infrastructure/.terraform/
infrastructure/terraform.tfstate*
```

---

## Verification Checklist

- [ ] `pnpm install` completes without errors
- [ ] `pnpm --filter @logicbridge/shared build` produces `packages/shared/dist/index.js`
- [ ] `pnpm --filter @logicbridge/shared typecheck` reports zero errors
- [ ] All types in `types.ts` are exported and importable in a test file via `@logicbridge/shared`
- [ ] `crypto.ts` sign/verify round-trip: sign a payload, verify with same key → `true`; verify with different key → `false`

---

## Output of Phase 1

```
LogicBridge/
├── packages/
│   ├── shared/
│   │   ├── src/
│   │   │   ├── types.ts       ✓
│   │   │   ├── crypto.ts      ✓
│   │   │   └── index.ts       ✓
│   │   ├── package.json       ✓
│   │   └── tsconfig.json      ✓
│   └── mcp-server/
│       ├── package.json       ✓  (deps declared, not yet implemented)
│       └── tsconfig.json      ✓
├── tsconfig.base.json         ✓
├── pnpm-workspace.yaml        ✓
├── turbo.json                 ✓
├── package.json               ✓
└── .gitignore                 ✓
```

**Next:** Phase 2 — The Brain (Hierarchical Memory System)
