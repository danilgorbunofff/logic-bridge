import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createServer } from 'node:http';
import type { webcrypto } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { MemoryOrchestrator } from './memory/MemoryOrchestrator.js';
import { AuditLogger } from './security/AuditLogger.js';
import { PermissionGate } from './security/PermissionGate.js';
import { registerMemoryTools } from './tools/memory-tools.js';
import { registerProjectTools } from './tools/project-tools.js';
import { registerAccessibilityTools } from './tools/accessibility-tools.js';
import { registerHandoffTools } from './tools/handoff-tools.js';
import { HandoffSerializer } from './handoff/HandoffSerializer.js';
import { startRestServer } from './api/restServer.js';

const PUBLIC_KEY_PATH = join(homedir(), '.logicbridge', 'public-key.json');

async function loadPublicKey(): Promise<webcrypto.JsonWebKey | null> {
  if (!existsSync(PUBLIC_KEY_PATH)) return null;
  const raw = await readFile(PUBLIC_KEY_PATH, 'utf-8');
  return JSON.parse(raw) as webcrypto.JsonWebKey;
}

function loadPrivateKey(): JsonWebKey | null {
  const encoded = process.env['LOGICBRIDGE_PRIVATE_KEY_JWK'];
  if (!encoded) return null;
  return JSON.parse(Buffer.from(encoded, 'base64').toString('utf-8')) as JsonWebKey;
}

async function main(): Promise<void> {
  const memory = new MemoryOrchestrator();
  const logger = new AuditLogger();

  // Load the public key written by the desktop app's PermissionBroker
  const publicKeyJwk = await loadPublicKey();
  let gate: PermissionGate | null = null;
  if (publicKeyJwk) {
    gate = new PermissionGate(logger, publicKeyJwk);
    process.stderr.write('[LogicBridge] PermissionGate active (public key loaded)\n');
  } else {
    process.stderr.write(
      '[LogicBridge] WARNING: No public-key.json found at ~/.logicbridge/ — ' +
      'running in permissive dev mode (no gate enforcement)\n',
    );
  }

  const server = new McpServer({
    name: 'logicbridge',
    version: '0.1.0',
  });

  registerMemoryTools(server, memory, gate);
  registerProjectTools(server, memory, gate);
  registerAccessibilityTools(server);

  // ── Handoff tools (require Ed25519 private key) ─────────────────────────────
  const privateKeyJwk = loadPrivateKey();
  let handoff: HandoffSerializer | null = null;
  if (privateKeyJwk) {
    handoff = new HandoffSerializer(memory, privateKeyJwk);
    registerHandoffTools(server, handoff);
    process.stderr.write('[LogicBridge] Handoff tools registered (private key loaded)\n');
  } else {
    process.stderr.write(
      '[LogicBridge] WARNING: LOGICBRIDGE_PRIVATE_KEY_JWK not set — ' +
      'handoff tools disabled\n',
    );
  }

  // ── REST API for web dashboard ────────────────────────────────────────────
  startRestServer(memory, logger, handoff);

  const isCloudMode = process.env['CLOUD_MODE'] === '1';

  if (isCloudMode) {
    // HTTP + SSE transport for remote Claude connections
    const PORT = Number(process.env['PORT'] ?? 3001);
    const transports = new Map<string, SSEServerTransport>();

    const httpServer = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);

      if (url.pathname === '/sse' && req.method === 'GET') {
        // Initial SSE connection
        const transport = new SSEServerTransport('/message', res);
        transports.set(transport.sessionId, transport);
        transport.onclose = () => { transports.delete(transport.sessionId); };
        await server.connect(transport);
        await transport.start();
      } else if (url.pathname === '/message' && req.method === 'POST') {
        // Client → server messages
        const sessionId = url.searchParams.get('sessionId');
        const transport = sessionId ? transports.get(sessionId) : undefined;
        if (transport) {
          await transport.handlePostMessage(req, res);
        } else {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unknown session' }));
        }
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
      }
    });

    httpServer.listen(PORT, () => {
      process.stderr.write(`[LogicBridge] Cloud mode, SSE transport on :${PORT}\n`);
    });
  } else {
    // stdio transport for local Claude Code integration
    const transport = new StdioServerTransport();
    await server.connect(transport);
    process.stderr.write('[LogicBridge MCP Server] Ready\n');
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`[LogicBridge] Fatal: ${String(err)}\n`);
  process.exit(1);
});
