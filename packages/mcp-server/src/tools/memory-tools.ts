import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { PermissionToken } from '@logicbridge/shared';
import type { MemoryOrchestrator } from '../memory/MemoryOrchestrator.js';
import type { PermissionGate } from '../security/PermissionGate.js';

const MemoryTierSchema = z.enum(['L1', 'L2', 'L3']);

export function registerMemoryTools(
  server: McpServer,
  memory: MemoryOrchestrator,
  gate: PermissionGate | null,
): void {

  // ── memory_recall ──────────────────────────────────────────────────────────
  server.tool(
    'memory_recall',
    'Search the hierarchical memory system (L1 session → L2 project → L3 global) ' +
    'for the most semantically relevant entries matching the query.',
    {
      query: z.string().min(1).max(2000).describe('Natural language search query'),
      userId: z.string().uuid().describe('User ID for privacy silo enforcement'),
      sessionId: z.string().uuid().optional().describe('Current session ID (required for L1)'),
      projectId: z.string().optional().describe('Project ID (required for L2 search)'),
      topK: z.number().int().min(1).max(20).default(5),
      minScore: z.number().min(0).max(1).default(0.7),
      tiers: z.array(MemoryTierSchema).default(['L1', 'L2', 'L3']),
    },
    async (args) => {
      try {
        const results = await memory.recall(args.query, {
          userId: args.userId,
          ...(args.sessionId != null ? { sessionId: args.sessionId } : {}),
          ...(args.projectId != null ? { projectId: args.projectId } : {}),
          topK: args.topK,
          minScore: args.minScore,
          tiers: args.tiers,
        });
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ results, count: results.length }, null, 2),
            },
          ],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ error: String(err) }) }],
          isError: true,
        };
      }
    },
  );

  // ── memory_remember ────────────────────────────────────────────────────────
  server.tool(
    'memory_remember',
    'Store a new memory entry in the specified tier. ' +
    'L1 = session-only, L2 = project-persistent, L3 = cross-project global.',
    {
      content: z.string().min(1).max(10000),
      tier: MemoryTierSchema,
      userId: z.string().uuid(),
      sessionId: z.string().uuid().optional(),
      projectId: z.string().optional(),
      tags: z.array(z.string()).default([]),
      token: z.string().optional().describe('JSON-serialized PermissionToken for file.write'),
    },
    async (args) => {
      try {
        // Gate check for write operations
        if (gate) {
          const parsedToken = args.token
            ? (JSON.parse(args.token) as PermissionToken)
            : undefined;
          const allowed = await gate.check({
            action: 'file.write',
            resource: `memory:${args.tier}`,
            agentId: 'memory_remember',
            userId: args.userId,
            ...(parsedToken ? { token: parsedToken } : {}),
          });
          if (!allowed) {
            return {
              content: [{ type: 'text' as const, text: JSON.stringify({ error: 'BLOCKED', reason: 'Permission denied for memory_remember' }) }],
              isError: true,
            };
          }
        }
        const entry = await memory.remember(args.content, args.tier, {
          userId: args.userId,
          ...(args.sessionId != null ? { sessionId: args.sessionId } : {}),
          ...(args.projectId != null ? { projectId: args.projectId } : {}),
          tags: args.tags,
        });
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ stored: entry }, null, 2) }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ error: String(err) }) }],
          isError: true,
        };
      }
    },
  );

  // ── memory_forget ──────────────────────────────────────────────────────────
  server.tool(
    'memory_forget',
    'Delete a memory entry from all tiers by its ID.',
    {
      entryId: z.string().uuid(),
      userId: z.string().uuid(),
      sessionId: z.string().uuid().optional(),
      projectId: z.string().optional(),
      token: z.string().optional().describe('JSON-serialized PermissionToken for file.delete'),
    },
    async (args) => {
      try {
        // Gate check for delete operations
        if (gate) {
          const parsedToken = args.token
            ? (JSON.parse(args.token) as PermissionToken)
            : undefined;
          const allowed = await gate.check({
            action: 'file.delete',
            resource: `memory:${args.entryId}`,
            agentId: 'memory_forget',
            userId: args.userId,
            ...(parsedToken ? { token: parsedToken } : {}),
          });
          if (!allowed) {
            return {
              content: [{ type: 'text' as const, text: JSON.stringify({ error: 'BLOCKED', reason: 'Permission denied for memory_forget' }) }],
              isError: true,
            };
          }
        }
        await memory.forget(args.entryId, {
          userId: args.userId,
          ...(args.sessionId != null ? { sessionId: args.sessionId } : {}),
          ...(args.projectId != null ? { projectId: args.projectId } : {}),
        });
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ deleted: args.entryId }) }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ error: String(err) }) }],
          isError: true,
        };
      }
    },
  );
}
