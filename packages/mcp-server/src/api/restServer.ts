import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { MemoryOrchestrator } from '../memory/MemoryOrchestrator.js';
import type { AuditLogger } from '../security/AuditLogger.js';
import type { AuditEvent, MemoryEntry } from '@logicbridge/shared';
import type { HandoffSerializer } from '../handoff/HandoffSerializer.js';

const REST_PORT = Number(process.env['REST_PORT'] ?? 3001);
const DASHBOARD_ORIGIN = process.env['DASHBOARD_ORIGIN'] ?? 'http://localhost:3002';

// ── Minimal router — no framework dependency ──────────────────────────────────

function parseUrl(url: string): { pathname: string; query: URLSearchParams } {
  const parsed = new URL(url, 'http://localhost');
  return { pathname: parsed.pathname, query: parsed.searchParams };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const MAX_BODY_SIZE = 1_048_576; // 1 MB
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      body += chunk.toString();
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    // Basic CORS for local dashboard only
    'Access-Control-Allow-Origin': DASHBOARD_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

export function startRestServer(memory: MemoryOrchestrator, logger: AuditLogger, handoff: HandoffSerializer | null): void {
  const server = createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': DASHBOARD_ORIGIN,
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    const { pathname, query } = parseUrl(req.url ?? '/');

    try {
      // ── GET /api/audit?limit=100 ─────────────────────────────────────────
      if (req.method === 'GET' && pathname === '/api/audit') {
        const limit = Math.min(Number(query.get('limit') ?? 100), 1000);
        const events = await logger.readRecent(limit);
        json(res, 200, { events, total: events.length });
        return;
      }

      // ── GET /api/memory/search?query=...&userId=...&projectId=...&topK=5 ──
      if (req.method === 'GET' && pathname === '/api/memory/search') {
        const q = query.get('query') ?? '';
        const userId = query.get('userId') ?? '';
        const projectId = query.get('projectId');
        const topK = Math.min(Number(query.get('topK') ?? 5), 20);
        if (!userId) { json(res, 400, { error: 'userId is required' }); return; }
        const results = await memory.recall(q, {
          userId, topK, tiers: ['L3'],
          ...(projectId ? { projectId } : {}),
        });
        json(res, 200, { results });
        return;
      }

      // ── POST /api/memory ─────────────────────────────────────────────────
      if (req.method === 'POST' && pathname === '/api/memory') {
        const raw = await readBody(req);
        let body: { content?: string; userId?: string; projectId?: string; tags?: string[] };
        try {
          body = JSON.parse(raw) as typeof body;
        } catch {
          json(res, 400, { error: 'Invalid JSON body' });
          return;
        }
        if (!body.content || !body.userId) {
          json(res, 400, { error: 'content and userId are required' }); return;
        }
        const entry: MemoryEntry = await memory.remember(body.content, 'L3', {
          userId: body.userId,
          tags: body.tags ?? [],
          ...(body.projectId ? { projectId: body.projectId } : {}),
        });
        json(res, 201, { entry });
        return;
      }

      // ── DELETE /api/memory/:id?userId=...&projectId=... ──────────────────
      if (req.method === 'DELETE' && pathname.startsWith('/api/memory/')) {
        const entryId = pathname.replace('/api/memory/', '');
        const userId = query.get('userId') ?? '';
        const projectId = query.get('projectId');
        if (!entryId || !userId) {
          json(res, 400, { error: 'entryId and userId are required' }); return;
        }
        await memory.forget(entryId, { userId, ...(projectId ? { projectId } : {}) });
        json(res, 200, { deleted: entryId });
        return;
      }

      // ── GET /api/analytics?userId=... ────────────────────────────────────
      if (req.method === 'GET' && pathname === '/api/analytics') {
        const events = await logger.readRecent(10_000);
        const analytics = computeAnalytics(events);
        json(res, 200, analytics);
        return;
      }

      // ── POST /handoff/serialize ──────────────────────────────────────────
      if (req.method === 'POST' && pathname === '/handoff/serialize') {
        if (!handoff) {
          json(res, 503, { error: 'Handoff not configured (missing private key)' });
          return;
        }
        const raw = await readBody(req);
        let body: { sessionId?: string; userId?: string };
        try {
          body = JSON.parse(raw) as typeof body;
        } catch {
          json(res, 400, { error: 'Invalid JSON body' });
          return;
        }
        if (!body.sessionId || !body.userId) {
          json(res, 400, { error: 'sessionId and userId are required' });
          return;
        }
        const s3Key = await handoff.serialize(body.sessionId, body.userId);
        json(res, 200, { success: true, s3Key });
        return;
      }

      json(res, 404, { error: 'Not found' });
    } catch (err) {
      json(res, 500, { error: String(err) });
    }
  });

  server.listen(REST_PORT, () => {
    process.stderr.write(`[LogicBridge REST API] Listening on :${REST_PORT}\n`);
  });
}

// ── Analytics computation ──────────────────────────────────────────────────────

interface AnalyticsPayload {
  totalEvents: number;
  allowedCount: number;
  blockedCount: number;
  cacheHitRate: number;
  estimatedTokensSaved: number;
  estimatedCostSavedUsd: number;
  eventsByDay: Array<{ date: string; allowed: number; blocked: number }>;
}

const AVG_TOKENS_PER_FULL_CONTEXT = 8000;
const AVG_TOKENS_PER_CACHED_RECALL = 400;
const COST_PER_1K_INPUT_TOKENS = 0.003; // Claude Sonnet approximate

function computeAnalytics(events: AuditEvent[]): AnalyticsPayload {
  const allowed = events.filter((e) => e.decision === 'ALLOWED').length;
  const blocked = events.filter((e) => e.decision === 'BLOCKED').length;

  // Rough heuristic: each cached recall replaced a full-context send
  const recallEvents = events.filter((e) => e.action === 'file.read' && e.decision === 'ALLOWED');
  const tokensSaved = recallEvents.length * (AVG_TOKENS_PER_FULL_CONTEXT - AVG_TOKENS_PER_CACHED_RECALL);
  const costSaved = (tokensSaved / 1000) * COST_PER_1K_INPUT_TOKENS;

  // Group by day for the timeline chart
  const byDay = new Map<string, { allowed: number; blocked: number }>();
  for (const e of events) {
    const day = e.timestamp.slice(0, 10);
    const existing = byDay.get(day) ?? { allowed: 0, blocked: 0 };
    if (e.decision === 'ALLOWED') existing.allowed++;
    else if (e.decision === 'BLOCKED') existing.blocked++;
    byDay.set(day, existing);
  }

  return {
    totalEvents: events.length,
    allowedCount: allowed,
    blockedCount: blocked,
    cacheHitRate: events.length > 0 ? allowed / events.length : 0,
    estimatedTokensSaved: tokensSaved,
    estimatedCostSavedUsd: Math.round(costSaved * 100) / 100,
    eventsByDay: [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, counts]) => ({ date, ...counts })),
  };
}
