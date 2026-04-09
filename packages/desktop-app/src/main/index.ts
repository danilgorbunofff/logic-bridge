import { app, BrowserWindow, ipcMain, powerMonitor } from 'electron';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type { PermissionAction, PermissionToken } from '@logicbridge/shared';
import { PermissionBroker } from './PermissionBroker.js';
import { SandboxManager } from './SandboxManager.js';
import { TrayManager } from './TrayManager.js';
import { AuditLogger } from '@logicbridge/mcp-server/security/AuditLogger';

let mainWindow: BrowserWindow;
const broker = new PermissionBroker();
const logger = new AuditLogger();
let activeSessionId = '';
let activeUserId = '';

// Pending permission requests awaiting user response from the renderer
const pendingRequests = new Map<string, {
  resolve: (token: PermissionToken | null) => void;
  action: PermissionAction;
  resource: string;
  agentId: string;
  userId: string;
}>();

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false, // Zero-Trust: renderer has no direct Node access
    },
  });

  mainWindow.on('close', (e) => {
    e.preventDefault();
    mainWindow.hide(); // Keep running in tray
  });

  if (process.env['ELECTRON_RENDERER_URL']) {
    await mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    await mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

/** HTTP server for cross-process permission requests from the MCP server. */
function startPermissionServer(): void {
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/permission') {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body) as {
            action: PermissionAction;
            resource: string;
            agentId: string;
            userId: string;
          };

          const requestId = uuidv4();

          // Send to renderer for user approval
          mainWindow.show();
          mainWindow.webContents.send('permission:request', {
            requestId,
            agentId: parsed.agentId,
            action: parsed.action,
            resource: parsed.resource,
          });

          // Wait for renderer response
          const timeout = setTimeout(() => {
            pendingRequests.delete(requestId);
            res.writeHead(408, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Permission request timed out' }));
          }, 120_000); // 2-minute timeout

          pendingRequests.set(requestId, {
            resolve: (token) => {
              clearTimeout(timeout);
              pendingRequests.delete(requestId);
              if (token) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ token }));
              } else {
                res.writeHead(403, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Permission denied by user' }));
              }
            },
            action: parsed.action,
            resource: parsed.resource,
            agentId: parsed.agentId,
            userId: parsed.userId,
          });
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid request body' }));
        }
      });
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    }
  });

  server.listen(3003, '127.0.0.1', () => {
    process.stderr.write('[LogicBridge] Permission server listening on http://127.0.0.1:3003\n');
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      process.stderr.write('[LogicBridge] Warning: Port 3003 in use, permission server not started\n');
    } else {
      process.stderr.write(`[LogicBridge] Permission server error: ${err.message}\n`);
    }
  });
}

app.whenReady().then(async () => {
  await broker.initialize();
  const sandbox = new SandboxManager(broker);
  await sandbox.initialize();

  await createWindow();

  const tray = new TrayManager(mainWindow);
  tray.initialize();

  startPermissionServer();

  // ── IPC: Permission response from renderer (ALLOW/DENY) ───────────────────

  ipcMain.on('permission:response', async (_event, payload: {
    requestId: string;
    allowed: boolean;
  }) => {
    const pending = pendingRequests.get(payload.requestId);
    if (!pending) return;

    if (payload.allowed) {
      const token = await broker.issueToken(
        pending.action,
        pending.resource,
        pending.agentId,
        pending.userId,
      );

      await logger.log({
        agentId: pending.agentId,
        userId: pending.userId,
        action: pending.action,
        resource: pending.resource,
        decision: 'ALLOWED',
        tokenId: token.tokenId,
      });

      // Push live audit event to renderer
      mainWindow.webContents.send('audit:new', {
        eventId: token.tokenId,
        timestamp: new Date().toISOString(),
        agentId: pending.agentId,
        userId: pending.userId,
        action: pending.action,
        resource: pending.resource,
        decision: 'ALLOWED',
        tokenId: token.tokenId,
      });

      tray.updateContextMenu('active');
      pending.resolve(token);
    } else {
      await logger.log({
        agentId: pending.agentId,
        userId: pending.userId,
        action: pending.action,
        resource: pending.resource,
        decision: 'BLOCKED',
        error: 'User denied permission',
      });

      // Push live audit event to renderer
      mainWindow.webContents.send('audit:new', {
        eventId: uuidv4(),
        timestamp: new Date().toISOString(),
        agentId: pending.agentId,
        userId: pending.userId,
        action: pending.action,
        resource: pending.resource,
        decision: 'BLOCKED',
        error: 'User denied permission',
      });

      tray.updateContextMenu('blocked');
      pending.resolve(null);
    }
  });

  // ── IPC: Active session tracking ─────────────────────────────────────────

  ipcMain.on('session:active', (_event, data: { sessionId: string; userId: string }) => {
    activeSessionId = data.sessionId;
    activeUserId = data.userId;
  });

  // ── IPC: Audit log reads ───────────────────────────────────────────────────

  ipcMain.handle('audit:getRecent', async (_event, limit: number) => {
    return logger.readRecent(limit);
  });

  // ── Handoff trigger (Phase 5) ──────────────────────────────────────────────

  powerMonitor.on('suspend', () => {
    mainWindow.webContents.send('system:suspend');

    if (!activeSessionId || !activeUserId) return;

    // Fire-and-forget handoff serialization via MCP server REST endpoint
    const payload = JSON.stringify({
      sessionId: activeSessionId,
      userId: activeUserId,
    });
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port: 3001,
        path: '/handoff/serialize',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        timeout: 10_000,
      },
      () => { /* response ignored — best-effort */ },
    );
    req.on('error', () => { /* MCP server may not be running in cloud mode */ });
    req.write(payload);
    req.end();
  });

  // Manual handoff trigger from renderer UI
  ipcMain.handle('handoff:trigger', async (_event, payload: { sessionId: string; userId: string }) => {
    const body = JSON.stringify(payload);
    return new Promise<{ success: boolean; error?: string }>((resolve) => {
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: 3001,
          path: '/handoff/serialize',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
          timeout: 30_000,
        },
        (res: IncomingMessage) => {
          let data = '';
          res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data) as { success: boolean; s3Key?: string };
              resolve({ success: parsed.success });
            } catch {
              resolve({ success: false, error: 'Invalid response from MCP server' });
            }
          });
        },
      );
      req.on('error', (err: Error) => { resolve({ success: false, error: err.message }); });
      req.on('timeout', () => { req.destroy(); resolve({ success: false, error: 'Timeout' }); });
      req.write(body);
      req.end();
    });
  });
});

app.on('window-all-closed', () => { /* keep running in tray */ });
