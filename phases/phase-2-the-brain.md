# Phase 2: The Brain — Hierarchical Memory System

## Prerequisites
- Phase 1 complete (`packages/shared` built, `packages/mcp-server` scaffolded)
- Docker Desktop running (for Qdrant)
- Node.js 18+

---

## Step 5 — Create `packages/mcp-server/src/memory/embedder.ts`

A lazy-initialized singleton. The model (~27 MB quantized ONNX) is downloaded on first call and cached to disk by the HuggingFace runtime.

```typescript
import { pipeline, FeatureExtractionPipeline } from '@huggingface/transformers';

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
const DIMENSIONS = 384;

let instance: FeatureExtractionPipeline | null = null;

async function getEmbedder(): Promise<FeatureExtractionPipeline> {
  if (!instance) {
    instance = await pipeline('feature-extraction', MODEL_ID, {
      dtype: 'q8',      // 8-bit quantized — 27 MB, best speed/quality tradeoff
      device: 'cpu',
    });
  }
  return instance;
}

export async function embed(text: string): Promise<number[]> {
  const embedder = await getEmbedder();
  const output = await embedder(text, { pooling: 'mean', normalize: true });
  // output.data is a Float32Array of length 384
  return Array.from(output.data as Float32Array);
}

export { DIMENSIONS };
```

**Key design choice:** `dtype: 'q8'` gives negligible accuracy loss (<0.5%) while keeping the model at ~27 MB and embedding latency under 20 ms on CPU.

---

## Step 6 — Create `packages/mcp-server/src/memory/L1Cache.ts`

Session-scoped in-process LRU cache. No network calls. Sub-millisecond lookups.

```typescript
import { LRUCache } from 'lru-cache';
import type { MemoryEntry } from '@logicbridge/shared';

// One LRU cache per sessionId, capped at 10 entries per session
// which maps to the "last 10 interactions" L1 spec.
const SESSION_MAX = 10;
const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

type SessionCache = LRUCache<string, MemoryEntry>;

export class L1Cache {
  // Map of sessionId → per-session LRU
  private readonly sessions = new Map<string, SessionCache>();

  private getOrCreateSession(sessionId: string): SessionCache {
    let cache = this.sessions.get(sessionId);
    if (!cache) {
      cache = new LRUCache<string, MemoryEntry>({
        max: SESSION_MAX,
        ttl: SESSION_TTL_MS,
        allowStale: false,
      });
      this.sessions.set(sessionId, cache);
    }
    return cache;
  }

  set(sessionId: string, entry: MemoryEntry): void {
    this.getOrCreateSession(sessionId).set(entry.id, entry);
  }

  get(sessionId: string, entryId: string): MemoryEntry | undefined {
    return this.getOrCreateSession(sessionId).get(entryId);
  }

  // Returns all entries in a session (newest first via LRU order)
  getAll(sessionId: string): MemoryEntry[] {
    const cache = this.sessions.get(sessionId);
    if (!cache) return [];
    return [...cache.values()];
  }

  // Semantic-style search: filter by keyword match in content (L1 is small, no vector needed)
  search(sessionId: string, query: string, topK = 5): MemoryEntry[] {
    const entries = this.getAll(sessionId);
    const q = query.toLowerCase();
    return entries
      .filter((e) => e.content.toLowerCase().includes(q))
      .slice(0, topK);
  }

  clearSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  // Called during handoff serialization (Phase 5)
  snapshot(sessionId: string): MemoryEntry[] {
    return this.getAll(sessionId);
  }

  // Called during handoff resume (Phase 5)
  restore(sessionId: string, entries: MemoryEntry[]): void {
    const cache = this.getOrCreateSession(sessionId);
    for (const entry of entries) {
      cache.set(entry.id, entry);
    }
  }
}
```

---

## Step 7 — Create `packages/mcp-server/src/memory/L2ProjectMemory.ts`

Vector-indexed store for project-specific knowledge. One Qdrant collection per project.

```typescript
import { QdrantClient } from '@qdrant/js-client-rest';
import { v4 as uuidv4 } from 'uuid';
import type { MemoryEntry, RecallContext } from '@logicbridge/shared';
import { embed, DIMENSIONS } from './embedder.js';

const QDRANT_URL = process.env['QDRANT_LOCAL_URL'] ?? 'http://localhost:6333';

function collectionName(projectId: string): string {
  // Sanitize: Qdrant names are alphanumeric + underscore, max 255 chars
  return `l2_project_${projectId.replace(/[^a-z0-9]/gi, '_').toLowerCase()}`;
}

export class L2ProjectMemory {
  private readonly client = new QdrantClient({ url: QDRANT_URL });

  // Ensure collection exists before upsert (idempotent)
  private async ensureCollection(projectId: string): Promise<void> {
    const name = collectionName(projectId);
    const { collections } = await this.client.getCollections();
    const exists = collections.some((c) => c.name === name);
    if (!exists) {
      await this.client.createCollection(name, {
        vectors: { size: DIMENSIONS, distance: 'Cosine' },
        optimizers_config: { default_segment_number: 2 },
        on_disk_payload: true,
      });
    }
  }

  async upsert(entry: MemoryEntry): Promise<void> {
    if (!entry.projectId) throw new Error('L2 entries require a projectId');
    await this.ensureCollection(entry.projectId);
    const vector = await embed(entry.content);
    await this.client.upsert(collectionName(entry.projectId), {
      wait: true,
      points: [
        {
          id: entry.id,
          vector,
          payload: {
            content: entry.content,
            tier: 'L2',
            projectId: entry.projectId,
            userId: entry.userId,
            tags: entry.tags,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
          },
        },
      ],
    });
  }

  async search(query: string, ctx: RecallContext): Promise<MemoryEntry[]> {
    if (!ctx.projectId) return [];
    await this.ensureCollection(ctx.projectId);
    const vector = await embed(query);
    const results = await this.client.search(collectionName(ctx.projectId), {
      vector,
      limit: ctx.topK ?? 5,
      score_threshold: ctx.minScore ?? 0.7,
      filter: {
        must: [
          { key: 'projectId', match: { value: ctx.projectId } },
          { key: 'userId', match: { value: ctx.userId } },
        ],
      },
      with_payload: true,
    });

    return results.map((r) => ({
      id: String(r.id),
      content: String((r.payload as Record<string, unknown>)['content'] ?? ''),
      tier: 'L2',
      projectId: ctx.projectId,
      userId: ctx.userId,
      tags: ((r.payload as Record<string, unknown>)['tags'] as string[]) ?? [],
      createdAt: String((r.payload as Record<string, unknown>)['createdAt'] ?? ''),
      updatedAt: String((r.payload as Record<string, unknown>)['updatedAt'] ?? ''),
      score: r.score,
    }));
  }

  async delete(entryId: string, projectId: string): Promise<void> {
    await this.client.delete(collectionName(projectId), {
      wait: true,
      points: [entryId],
    });
  }
}
```

---

## Step 8 — Create `packages/mcp-server/src/memory/L3GlobalKnowledge.ts`

User-level global memory — persisted in Qdrant Cloud. Structure mirrors L2 but uses cloud credentials.

```typescript
import { QdrantClient } from '@qdrant/js-client-rest';
import type { MemoryEntry, RecallContext } from '@logicbridge/shared';
import { embed, DIMENSIONS } from './embedder.js';

function collectionName(userId: string): string {
  return `l3_global_${userId.replace(/[^a-z0-9]/gi, '_').toLowerCase()}`;
}

export class L3GlobalKnowledge {
  private readonly client: QdrantClient;

  constructor() {
    const url = process.env['QDRANT_CLOUD_URL'];
    const apiKey = process.env['QDRANT_CLOUD_API_KEY'];
    // Gracefully degrade to local if cloud creds not configured
    this.client = url && apiKey
      ? new QdrantClient({ url, apiKey })
      : new QdrantClient({ url: process.env['QDRANT_LOCAL_URL'] ?? 'http://localhost:6333' });
  }

  private async ensureCollection(userId: string): Promise<void> {
    const name = collectionName(userId);
    const { collections } = await this.client.getCollections();
    const exists = collections.some((c) => c.name === name);
    if (!exists) {
      await this.client.createCollection(name, {
        vectors: { size: DIMENSIONS, distance: 'Cosine' },
        on_disk_payload: true,
      });
    }
  }

  async upsert(entry: MemoryEntry): Promise<void> {
    await this.ensureCollection(entry.userId);
    const vector = await embed(entry.content);
    await this.client.upsert(collectionName(entry.userId), {
      wait: true,
      points: [
        {
          id: entry.id,
          vector,
          payload: {
            content: entry.content,
            tier: 'L3',
            userId: entry.userId,
            tags: entry.tags,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
          },
        },
      ],
    });
  }

  async search(query: string, ctx: RecallContext): Promise<MemoryEntry[]> {
    await this.ensureCollection(ctx.userId);
    const vector = await embed(query);
    const results = await this.client.search(collectionName(ctx.userId), {
      vector,
      limit: ctx.topK ?? 5,
      score_threshold: ctx.minScore ?? 0.65, // L3 uses a slightly lower threshold
      filter: {
        must: [{ key: 'userId', match: { value: ctx.userId } }],
      },
      with_payload: true,
    });

    return results.map((r) => ({
      id: String(r.id),
      content: String((r.payload as Record<string, unknown>)['content'] ?? ''),
      tier: 'L3',
      userId: ctx.userId,
      tags: ((r.payload as Record<string, unknown>)['tags'] as string[]) ?? [],
      createdAt: String((r.payload as Record<string, unknown>)['createdAt'] ?? ''),
      updatedAt: String((r.payload as Record<string, unknown>)['updatedAt'] ?? ''),
      score: r.score,
    }));
  }

  async delete(entryId: string, userId: string): Promise<void> {
    await this.client.delete(collectionName(userId), {
      wait: true,
      points: [entryId],
    });
  }
}
```

---

## Step 9 — Create `packages/mcp-server/src/memory/MemoryOrchestrator.ts`

The cascade engine. L1 → L2 → L3 on recall. Writes propagate to appropriate tiers.

```typescript
import { v4 as uuidv4 } from 'uuid';
import type { MemoryEntry, MemoryTier, RecallContext } from '@logicbridge/shared';
import { L1Cache } from './L1Cache.js';
import { L2ProjectMemory } from './L2ProjectMemory.js';
import { L3GlobalKnowledge } from './L3GlobalKnowledge.js';

export class MemoryOrchestrator {
  private readonly l1 = new L1Cache();
  private readonly l2 = new L2ProjectMemory();
  private readonly l3 = new L3GlobalKnowledge();

  // ── Recall: cascade L1 → L2 → L3 ──────────────────────────────────────────

  async recall(query: string, ctx: RecallContext): Promise<MemoryEntry[]> {
    const tiers = ctx.tiers ?? ['L1', 'L2', 'L3'];
    const results: MemoryEntry[] = [];

    if (tiers.includes('L1') && ctx.sessionId) {
      const l1Hits = this.l1.search(ctx.sessionId, query, ctx.topK ?? 5);
      results.push(...l1Hits);
    }

    // Short-circuit: if L1 already has enough high-quality hits, skip deeper tiers
    if (results.length >= (ctx.topK ?? 5)) {
      return results.slice(0, ctx.topK ?? 5);
    }

    if (tiers.includes('L2') && ctx.projectId) {
      const l2Hits = await this.l2.search(query, ctx);
      // Promote top L2 hit to L1 for faster future access
      if (l2Hits[0] && ctx.sessionId) {
        this.l1.set(ctx.sessionId, { ...l2Hits[0], tier: 'L1' });
      }
      results.push(...l2Hits);
    }

    if (results.length >= (ctx.topK ?? 5)) {
      return results.slice(0, ctx.topK ?? 5);
    }

    if (tiers.includes('L3')) {
      const l3Hits = await this.l3.search(query, ctx);
      results.push(...l3Hits);
    }

    // Sort by score descending (L1 entries won't have a score — treat as 1.0)
    return results
      .sort((a, b) => (b.score ?? 1) - (a.score ?? 1))
      .slice(0, ctx.topK ?? 5);
  }

  // ── Remember: write to specified tier(s) ───────────────────────────────────

  async remember(
    content: string,
    tier: MemoryTier,
    metadata: Omit<MemoryEntry, 'id' | 'content' | 'tier' | 'createdAt' | 'updatedAt'>,
  ): Promise<MemoryEntry> {
    const now = new Date().toISOString();
    const entry: MemoryEntry = {
      id: uuidv4(),
      content,
      tier,
      createdAt: now,
      updatedAt: now,
      ...metadata,
    };

    if (tier === 'L1') {
      if (!entry.sessionId) throw new Error('L1 entries require a sessionId');
      this.l1.set(entry.sessionId, entry);
    } else if (tier === 'L2') {
      // Write L1 immediately for fast access this session, L2 async
      if (entry.sessionId) this.l1.set(entry.sessionId, { ...entry, tier: 'L1' });
      await this.l2.upsert(entry);
    } else if (tier === 'L3') {
      // Write L1+L2 immediately, L3 async
      if (entry.sessionId) this.l1.set(entry.sessionId, { ...entry, tier: 'L1' });
      if (entry.projectId) await this.l2.upsert({ ...entry, tier: 'L2' });
      await this.l3.upsert(entry);
    }

    return entry;
  }

  // ── Forget: delete from all tiers ──────────────────────────────────────────

  async forget(
    entryId: string,
    ctx: { sessionId?: string; projectId?: string; userId: string },
  ): Promise<void> {
    if (ctx.sessionId) this.l1.clearSession(ctx.sessionId); // clears whole session (L1 is ephemeral)
    if (ctx.projectId) await this.l2.delete(entryId, ctx.projectId);
    await this.l3.delete(entryId, ctx.userId);
  }

  // ── Handoff helpers (used by Phase 5) ──────────────────────────────────────

  snapshotSession(sessionId: string): MemoryEntry[] {
    return this.l1.snapshot(sessionId);
  }

  restoreSession(sessionId: string, entries: MemoryEntry[]): void {
    this.l1.restore(sessionId, entries);
  }
}
```

---

## Step 10 — Create `infrastructure/docker-compose.yml`

```yaml
version: '3.8'

services:
  qdrant:
    image: qdrant/qdrant:v1.13.0
    container_name: logicbridge-qdrant
    ports:
      - '6333:6333'   # REST API
      - '6334:6334'   # gRPC (not used in v1, reserved)
    volumes:
      - qdrant_data:/qdrant/storage
    environment:
      QDRANT__SERVICE__GRPC_PORT: '6334'
    restart: unless-stopped
    healthcheck:
      test: ['CMD', 'curl', '-f', 'http://localhost:6333/healthz']
      interval: 10s
      timeout: 5s
      retries: 5

volumes:
  qdrant_data:
    driver: local
```

Start with:
```bash
docker compose -f infrastructure/docker-compose.yml up -d
```

Verify: `curl http://localhost:6333/healthz` → `{"title":"qdrant - vector search engine",...}`

---

## Step 11 — Create `packages/mcp-server/src/tools/memory-tools.ts`

Registers the three core memory MCP tools with `zod`-validated schemas.

```typescript
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MemoryOrchestrator } from '../memory/MemoryOrchestrator.js';

const MemoryTierSchema = z.enum(['L1', 'L2', 'L3']);

export function registerMemoryTools(server: McpServer, memory: MemoryOrchestrator): void {

  // ── memory_recall ──────────────────────────────────────────────────────────
  server.addTool({
    name: 'memory_recall',
    description:
      'Search the hierarchical memory system (L1 session → L2 project → L3 global) ' +
      'for the most semantically relevant entries matching the query.',
    inputSchema: z.object({
      query: z.string().min(1).max(2000).describe('Natural language search query'),
      userId: z.string().uuid().describe('User ID for privacy silo enforcement'),
      sessionId: z.string().uuid().optional().describe('Current session ID (required for L1)'),
      projectId: z.string().optional().describe('Project ID (required for L2 search)'),
      topK: z.number().int().min(1).max(20).default(5),
      minScore: z.number().min(0).max(1).default(0.7),
      tiers: z.array(MemoryTierSchema).default(['L1', 'L2', 'L3']),
    }),
    handler: async (args) => {
      const results = await memory.recall(args.query, {
        userId: args.userId,
        sessionId: args.sessionId,
        projectId: args.projectId,
        topK: args.topK,
        minScore: args.minScore,
        tiers: args.tiers,
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ results, count: results.length }, null, 2),
          },
        ],
      };
    },
  });

  // ── memory_remember ────────────────────────────────────────────────────────
  server.addTool({
    name: 'memory_remember',
    description:
      'Store a new memory entry in the specified tier. ' +
      'L1 = session-only, L2 = project-persistent, L3 = cross-project global.',
    inputSchema: z.object({
      content: z.string().min(1).max(10000),
      tier: MemoryTierSchema,
      userId: z.string().uuid(),
      sessionId: z.string().uuid().optional(),
      projectId: z.string().optional(),
      tags: z.array(z.string()).default([]),
    }),
    handler: async (args) => {
      const entry = await memory.remember(args.content, args.tier, {
        userId: args.userId,
        sessionId: args.sessionId,
        projectId: args.projectId,
        tags: args.tags,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ stored: entry }, null, 2) }],
      };
    },
  });

  // ── memory_forget ──────────────────────────────────────────────────────────
  server.addTool({
    name: 'memory_forget',
    description: 'Delete a memory entry from all tiers by its ID.',
    inputSchema: z.object({
      entryId: z.string().uuid(),
      userId: z.string().uuid(),
      sessionId: z.string().uuid().optional(),
      projectId: z.string().optional(),
    }),
    handler: async (args) => {
      await memory.forget(args.entryId, {
        userId: args.userId,
        sessionId: args.sessionId,
        projectId: args.projectId,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ deleted: args.entryId }) }],
      };
    },
  });
}
```

---

## Step 12 — Create `packages/mcp-server/src/tools/project-tools.ts`

Two tools: index a directory into L2, and retrieve context from it.

```typescript
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, extname, relative } from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type { MemoryOrchestrator } from '../memory/MemoryOrchestrator.js';

// ── Chunk helpers ─────────────────────────────────────────────────────────────

const SUPPORTED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.rs',
  '.md', '.json', '.yaml', '.yml', '.toml', '.env.example',
  '.css', '.scss', '.html',
]);

const CHUNK_SIZE = 1500;       // characters per chunk (fits ~400 tokens in MiniLM)
const CHUNK_OVERLAP = 200;     // overlap between chunks for better context continuity
const MAX_FILE_SIZE = 200_000; // skip files > 200 KB

function chunkText(text: string, filePath: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(start + CHUNK_SIZE, text.length);
    chunks.push(`[File: ${filePath}]\n${text.slice(start, end)}`);
    start += CHUNK_SIZE - CHUNK_OVERLAP;
  }
  return chunks;
}

async function* walkDir(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', '.git', 'dist', '.turbo'].includes(entry.name)) {
        yield* walkDir(full);
      }
    } else if (SUPPORTED_EXTENSIONS.has(extname(entry.name))) {
      yield full;
    }
  }
}

export function registerProjectTools(server: McpServer, memory: MemoryOrchestrator): void {

  // ── project_index ──────────────────────────────────────────────────────────
  server.addTool({
    name: 'project_index',
    description:
      'Walk a directory, chunk all source files, embed them, and store in L2 project memory. ' +
      'Run once per project, or after major refactors.',
    inputSchema: z.object({
      directoryPath: z.string().describe('Absolute path to the project root'),
      projectId: z.string().min(1),
      userId: z.string().uuid(),
      tags: z.array(z.string()).default([]),
    }),
    handler: async (args) => {
      let indexed = 0;
      let skipped = 0;

      for await (const filePath of walkDir(args.directoryPath)) {
        const info = await stat(filePath);
        if (info.size > MAX_FILE_SIZE) { skipped++; continue; }
        const text = await readFile(filePath, 'utf-8');
        const relPath = relative(args.directoryPath, filePath);
        const chunks = chunkText(text, relPath);
        for (const chunk of chunks) {
          await memory.remember(chunk, 'L2', {
            userId: args.userId,
            projectId: args.projectId,
            tags: [...args.tags, relPath],
          });
          indexed++;
        }
      }
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({ indexed, skipped, projectId: args.projectId }),
        }],
      };
    },
  });

  // ── project_get_context ────────────────────────────────────────────────────
  server.addTool({
    name: 'project_get_context',
    description:
      'Semantically search the indexed project files and return the most relevant chunks. ' +
      'Use this instead of reading whole files to minimize token consumption.',
    inputSchema: z.object({
      query: z.string().min(1).max(2000),
      projectId: z.string().min(1),
      userId: z.string().uuid(),
      topK: z.number().int().min(1).max(10).default(5),
      minScore: z.number().min(0).max(1).default(0.72),
    }),
    handler: async (args) => {
      const results = await memory.recall(args.query, {
        userId: args.userId,
        projectId: args.projectId,
        topK: args.topK,
        minScore: args.minScore,
        tiers: ['L2'],
      });
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({ results, count: results.length }, null, 2),
        }],
      };
    },
  });
}
```

---

## Step 13 — Create `packages/mcp-server/src/index.ts`

The server entry point. This is the file Claude Code or any MCP client spawns.

```typescript
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { MemoryOrchestrator } from './memory/MemoryOrchestrator.js';
import { registerMemoryTools } from './tools/memory-tools.js';
import { registerProjectTools } from './tools/project-tools.js';

async function main(): Promise<void> {
  const memory = new MemoryOrchestrator();

  const server = new McpServer({
    name: 'logicbridge',
    version: '0.1.0',
  });

  registerMemoryTools(server, memory);
  registerProjectTools(server, memory);

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Drain stderr so Claude Code doesn't treat logs as protocol errors
  process.stderr.write('[LogicBridge MCP Server] Ready\n');
}

main().catch((err: unknown) => {
  process.stderr.write(`[LogicBridge] Fatal: ${String(err)}\n`);
  process.exit(1);
});
```

---

## Step 14 — Create `packages/mcp-server/.env.example`

```bash
# Qdrant local (docker-compose)
QDRANT_LOCAL_URL=http://localhost:6333

# Qdrant Cloud (optional — L3 will fall back to local if not set)
QDRANT_CLOUD_URL=https://your-cluster.us-east-0-1.aws.cloud.qdrant.io
QDRANT_CLOUD_API_KEY=your_api_key_here
```

Copy to `.env` and fill in values. The `.env` file is git-ignored.

---

## Verification Checklist

```bash
# 1. Start Qdrant
docker compose -f infrastructure/docker-compose.yml up -d

# 2. Build the server
pnpm --filter @logicbridge/mcp-server build

# 3. Run via MCP Inspector (interactive tool tester)
npx @modelcontextprotocol/inspector node packages/mcp-server/dist/index.js
```

In the Inspector UI:
- [ ] Call `memory_remember` with `tier: "L2"`, a valid `userId`, `projectId`, and `content` → returns stored entry with UUID
- [ ] Call `memory_recall` with the same `query` words and matching `projectId` → returns the stored entry with `score > 0.7`
- [ ] Call `memory_forget` with the returned `entryId` → entry no longer returned on re-recall
- [ ] Call `project_index` on `packages/shared/src` → returns `{ indexed: N, skipped: 0 }`
- [ ] Call `project_get_context` with `query: "Ed25519 sign"` and same `projectId` → returns `crypto.ts` chunks
- [ ] Verify Qdrant collections were created: `curl http://localhost:6333/collections`

---

## Output of Phase 2

```
packages/mcp-server/src/
├── index.ts                        ✓  (runnable MCP server)
├── memory/
│   ├── embedder.ts                 ✓  (offline, q8-quantized)
│   ├── L1Cache.ts                  ✓  (in-process LRU)
│   ├── L2ProjectMemory.ts          ✓  (Qdrant local)
│   ├── L3GlobalKnowledge.ts        ✓  (Qdrant Cloud / local fallback)
│   └── MemoryOrchestrator.ts       ✓  (L1→L2→L3 cascade)
└── tools/
    ├── memory-tools.ts             ✓  (3 MCP tools)
    └── project-tools.ts            ✓  (2 MCP tools)

infrastructure/
└── docker-compose.yml              ✓  (Qdrant dev container)
```

**Next:** Phase 3 — The Guard (Zero-Trust Desktop Sandbox)
