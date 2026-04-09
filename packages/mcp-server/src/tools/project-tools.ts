import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, extname, relative } from 'node:path';
import type { PermissionToken } from '@logicbridge/shared';
import type { MemoryOrchestrator } from '../memory/MemoryOrchestrator.js';
import type { PermissionGate } from '../security/PermissionGate.js';

const SUPPORTED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.rs',
  '.md', '.json', '.yaml', '.yml', '.toml', '.env.example',
  '.css', '.scss', '.html',
]);

const CHUNK_SIZE = 1500;
const CHUNK_OVERLAP = 200;
const MAX_FILE_SIZE = 200_000;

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

export function registerProjectTools(
  server: McpServer,
  memory: MemoryOrchestrator,
  gate: PermissionGate | null,
): void {

  // ── project_index ──────────────────────────────────────────────────────────
  server.tool(
    'project_index',
    'Walk a directory, chunk all source files, embed them, and store in L2 project memory. ' +
    'Run once per project, or after major refactors.',
    {
      directoryPath: z.string().describe('Absolute path to the project root'),
      projectId: z.string().min(1),
      userId: z.string().uuid(),
      tags: z.array(z.string()).default([]),
      token: z.string().optional().describe('JSON-serialized PermissionToken for file.read'),
    },
    async (args) => {
      try {
        // Gate check for file read operations
        if (gate) {
          const parsedToken = args.token
            ? (JSON.parse(args.token) as PermissionToken)
            : undefined;
          const allowed = await gate.check({
            action: 'file.read',
            resource: args.directoryPath,
            agentId: 'project_index',
            userId: args.userId,
            ...(parsedToken ? { token: parsedToken } : {}),
          });
          if (!allowed) {
            return {
              content: [{ type: 'text' as const, text: JSON.stringify({ error: 'BLOCKED', reason: 'Permission denied for project_index' }) }],
              isError: true,
            };
          }
        }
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
            type: 'text' as const,
            text: JSON.stringify({ indexed, skipped, projectId: args.projectId }),
          }],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ error: String(err) }) }],
          isError: true,
        };
      }
    },
  );

  // ── project_get_context ────────────────────────────────────────────────────
  server.tool(
    'project_get_context',
    'Semantically search the indexed project files and return the most relevant chunks. ' +
    'Use this instead of reading whole files to minimize token consumption.',
    {
      query: z.string().min(1).max(2000),
      projectId: z.string().min(1),
      userId: z.string().uuid(),
      topK: z.number().int().min(1).max(10).default(5),
      minScore: z.number().min(0).max(1).default(0.72),
    },
    async (args) => {
      try {
        const results = await memory.recall(args.query, {
          userId: args.userId,
          projectId: args.projectId,
          topK: args.topK,
          minScore: args.minScore,
          tiers: ['L2'],
        });
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({ results, count: results.length }, null, 2),
          }],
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
