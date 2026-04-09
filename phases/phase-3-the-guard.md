# Phase 3: The Guard — Zero-Trust Desktop Sandbox

## Prerequisites
- Phase 1 complete (`packages/shared` built)
- Phase 2 complete (MCP server runnable)
- Node.js 18+, pnpm 9+
- Basic knowledge of Electron main/renderer process split

---

## Step 14 — Scaffold `packages/desktop-app`

Create `packages/desktop-app/package.json`:

```json
{
  "name": "@logicbridge/desktop-app",
  "version": "0.1.0",
  "private": true,
  "main": "dist/main/index.js",
  "scripts": {
    "dev": "electron-vite dev",
    "build": "electron-vite build",
    "preview": "electron-vite preview",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "clean": "rimraf dist out"
  },
  "dependencies": {
    "@logicbridge/shared": "workspace:*",
    "electron-updater": "^6.3.0",
    "keytar": "^7.9.0"
  },
  "devDependencies": {
    "@electron-toolkit/preload": "^3.0.0",
    "@electron-toolkit/utils": "^3.0.0",
    "electron": "^34.0.0",
    "electron-builder": "^25.0.0",
    "electron-vite": "^3.0.0",
    "@vitejs/plugin-react": "^4.3.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "typescript": "^5.7.0",
    "rimraf": "^6.0.0"
  }
}
```

Create `packages/desktop-app/tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "jsx": "react-jsx",
    "lib": ["ES2022", "DOM", "DOM.Iterable"]
  },
  "include": ["src/**/*", "electron.vite.config.ts"]
}
```

Create `packages/desktop-app/electron.vite.config.ts`:

```typescript
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    plugins: [react()],
  },
});
```

---

## Step 15 — Create `packages/desktop-app/src/main/PermissionBroker.ts`

Manages the Ed25519 identity keypair for this device. The private key lives in the OS keychain (macOS Keychain / Windows Credential Manager) via `keytar`. Never written to disk in plaintext.

```typescript
import keytar from 'keytar';
import type { PermissionToken, PermissionAction } from '@logicbridge/shared';
import { generateKeyPair, sign, verify } from '@logicbridge/shared';
import { v4 as uuidv4 } from 'uuid';

const KEYCHAIN_SERVICE = 'logicbridge';
const KEYCHAIN_ACCOUNT_PRIVATE = 'ed25519-private-key';
const KEYCHAIN_ACCOUNT_PUBLIC = 'ed25519-public-key';

const TOKEN_TTL_MS = 60_000; // Tokens expire after 60 seconds

export class PermissionBroker {
  private publicKeyJwk: JsonWebKey | null = null;
  private privateKeyJwk: JsonWebKey | null = null;

  // ── Initialization ──────────────────────────────────────────────────────────

  async initialize(): Promise<void> {
    const storedPrivate = await keytar.getPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_PRIVATE);
    const storedPublic = await keytar.getPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_PUBLIC);

    if (storedPrivate && storedPublic) {
      this.privateKeyJwk = JSON.parse(storedPrivate) as JsonWebKey;
      this.publicKeyJwk = JSON.parse(storedPublic) as JsonWebKey;
    } else {
      // First run: generate and persist keypair
      const { publicKeyJwk, privateKeyJwk } = await generateKeyPair();
      await keytar.setPassword(
        KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_PRIVATE, JSON.stringify(privateKeyJwk)
      );
      await keytar.setPassword(
        KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_PUBLIC, JSON.stringify(publicKeyJwk)
      );
      this.publicKeyJwk = publicKeyJwk;
      this.privateKeyJwk = privateKeyJwk;
    }
  }

  // ── Token Issuance (called by the user clicking ALLOW in PermissionDialog) ──

  async issueToken(
    action: PermissionAction,
    resource: string,
    agentId: string,
    userId: string,
  ): Promise<PermissionToken> {
    if (!this.privateKeyJwk) throw new Error('PermissionBroker not initialized');
    const now = Date.now();
    const payload = {
      tokenId: uuidv4(),
      issuedAt: now,
      expiresAt: now + TOKEN_TTL_MS,
      action,
      resource,
      agentId,
      userId,
    };
    const signature = await sign(payload, this.privateKeyJwk);
    return { ...payload, signature };
  }

  // ── Token Verification (called by PermissionGate in mcp-server) ─────────────

  async verifyToken(token: PermissionToken): Promise<boolean> {
    if (!this.publicKeyJwk) return false;
    if (Date.now() > token.expiresAt) return false; // Expired
    const { signature, ...payload } = token;
    return verify(payload, signature, this.publicKeyJwk);
  }

  getPublicKeyJwk(): JsonWebKey {
    if (!this.publicKeyJwk) throw new Error('PermissionBroker not initialized');
    return this.publicKeyJwk;
  }
}
```

---

## Step 16 — Create `packages/desktop-app/src/main/SandboxManager.ts`

Intercepts all outbound network requests from the Electron process and blocks them unless a valid `PermissionToken` accompanies them.

```typescript
import { session, net } from 'electron';
import type { PermissionToken } from '@logicbridge/shared';
import type { PermissionBroker } from './PermissionBroker.js';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';

interface Whitelist {
  domains: string[];
}

export class SandboxManager {
  private whitelist: Whitelist = { domains: [] };
  private readonly whitelistPath: string;

  constructor(private readonly broker: PermissionBroker) {
    this.whitelistPath = join(app.getPath('userData'), 'whitelist.json');
  }

  async initialize(): Promise<void> {
    await this.loadWhitelist();
    this.installNetworkInterceptor();
  }

  private async loadWhitelist(): Promise<void> {
    try {
      const raw = await readFile(this.whitelistPath, 'utf-8');
      this.whitelist = JSON.parse(raw) as Whitelist;
    } catch {
      // First run — start with empty whitelist
      this.whitelist = { domains: ['localhost', '127.0.0.1'] };
      await this.saveWhitelist();
    }
  }

  private async saveWhitelist(): Promise<void> {
    await writeFile(this.whitelistPath, JSON.stringify(this.whitelist, null, 2), 'utf-8');
  }

  // Block all outbound requests not in the whitelist or lacking a valid token
  private installNetworkInterceptor(): void {
    session.defaultSession.webRequest.onBeforeSendHeaders(
      { urls: ['<all_urls>'] },
      async (details, callback) => {
        const url = new URL(details.url);

        // Always allow localhost (Qdrant, MCP server itself)
        if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
          callback({ requestHeaders: details.requestHeaders });
          return;
        }

        // Allow whitelisted domains
        if (this.whitelist.domains.includes(url.hostname)) {
          callback({ requestHeaders: details.requestHeaders });
          return;
        }

        // Check for PermissionToken in the X-Permission-Token header
        const rawToken = details.requestHeaders['X-Permission-Token'];
        if (rawToken) {
          try {
            const token: PermissionToken = JSON.parse(rawToken) as PermissionToken;
            if (
              await this.broker.verifyToken(token) &&
              token.action === 'network.egress' &&
              token.resource === url.hostname
            ) {
              callback({ requestHeaders: details.requestHeaders });
              return;
            }
          } catch {
            // Invalid token JSON — fall through to block
          }
        }

        // Block everything else
        callback({ cancel: true });
      },
    );
  }

  async addToWhitelist(domain: string): Promise<void> {
    if (!this.whitelist.domains.includes(domain)) {
      this.whitelist.domains.push(domain);
      await this.saveWhitelist();
    }
  }
}
```

---

## Step 17 — Create `packages/desktop-app/src/main/TrayManager.ts`

System tray icon with a context menu. Uses `nativeImage` for cross-platform icon support.

```typescript
import { Tray, Menu, nativeImage, BrowserWindow, app } from 'electron';
import { join } from 'node:path';

export class TrayManager {
  private tray: Tray | null = null;

  constructor(private readonly mainWindow: BrowserWindow) {}

  initialize(): void {
    // Use a 16x16 or 22x22 icon — monochrome PNG recommended for tray
    const iconPath = join(__dirname, '../../resources/tray-icon.png');
    const icon = nativeImage.createFromPath(iconPath);
    this.tray = new Tray(icon.resize({ width: 16, height: 16 }));
    this.tray.setToolTip('LogicBridge — Active');
    this.updateContextMenu('idle');
  }

  updateContextMenu(status: 'idle' | 'active' | 'blocked'): void {
    const statusLabel = {
      idle: '● Idle',
      active: '⚡ Agent Active',
      blocked: '⛔ Action Blocked',
    }[status];

    const menu = Menu.buildFromTemplate([
      { label: statusLabel, enabled: false },
      { type: 'separator' },
      {
        label: 'Open Dashboard',
        click: () => {
          this.mainWindow.show();
          this.mainWindow.webContents.send('navigate', '/');
        },
      },
      {
        label: 'Audit Log',
        click: () => {
          this.mainWindow.show();
          this.mainWindow.webContents.send('navigate', '/logs');
        },
      },
      { type: 'separator' },
      {
        label: 'Quit LogicBridge',
        click: () => app.quit(),
      },
    ]);

    this.tray!.setContextMenu(menu);
  }
}
```

---

## Step 18 — Create `packages/mcp-server/src/security/AuditLogger.ts`

Appends a JSONL entry to `~/.logicbridge/audit.log` on every tool call decision. JSONL means each line is a self-contained parseable JSON object — easy to tail, grep, or load into a dashboard.

```typescript
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { v4 as uuidv4 } from 'uuid';
import type { AuditEvent, PermissionAction, AuditDecision } from '@logicbridge/shared';

const LOG_DIR = join(homedir(), '.logicbridge');
const LOG_PATH = join(LOG_DIR, 'audit.log');

export class AuditLogger {
  private initialized = false;

  private async ensureLogDir(): Promise<void> {
    if (!this.initialized) {
      await mkdir(LOG_DIR, { recursive: true });
      this.initialized = true;
    }
  }

  async log(params: {
    agentId: string;
    userId: string;
    action: PermissionAction;
    resource: string;
    decision: AuditDecision;
    tokenId?: string;
    durationMs?: number;
    error?: string;
  }): Promise<AuditEvent> {
    await this.ensureLogDir();
    const event: AuditEvent = {
      eventId: uuidv4(),
      timestamp: new Date().toISOString(),
      ...params,
    };
    // JSONL: one JSON object per line, newline-terminated
    await appendFile(LOG_PATH, JSON.stringify(event) + '\n', 'utf-8');
    return event;
  }

  // Read the last N events (used by LogViewer and AuditLogs page)
  async readRecent(limit = 100): Promise<AuditEvent[]> {
    const { readFile } = await import('node:fs/promises');
    const { existsSync } = await import('node:fs');
    if (!existsSync(LOG_PATH)) return [];
    const raw = await readFile(LOG_PATH, 'utf-8');
    const lines = raw.trim().split('\n').filter(Boolean);
    return lines
      .slice(-limit)
      .map((line) => JSON.parse(line) as AuditEvent)
      .reverse(); // newest first
  }
}
```

---

## Step 19 — Create `packages/mcp-server/src/security/PermissionGate.ts`

Every sensitive MCP tool call passes through this gate. If the call touches the file system or network, a `PermissionToken` is required — otherwise it is blocked and logged.

```typescript
import type { PermissionToken, PermissionAction } from '@logicbridge/shared';
import { verify } from '@logicbridge/shared';
import type { AuditLogger } from './AuditLogger.js';

// Actions that require an explicit user-signed token
const SENSITIVE_ACTIONS: PermissionAction[] = [
  'file.read', 'file.write', 'file.delete',
  'network.egress', 'process.spawn',
  'clipboard.read', 'clipboard.write',
];

export class PermissionGate {
  constructor(
    private readonly logger: AuditLogger,
    // The public key JWK exported from the user's PermissionBroker in the desktop app
    // Loaded from ~/.logicbridge/public-key.json at server startup
    private readonly publicKeyJwk: JsonWebKey,
  ) {}

  async check(params: {
    action: PermissionAction;
    resource: string;
    agentId: string;
    userId: string;
    token?: PermissionToken;
  }): Promise<boolean> {
    const { action, resource, agentId, userId, token } = params;

    // Non-sensitive actions pass without a token
    if (!SENSITIVE_ACTIONS.includes(action)) {
      await this.logger.log({ agentId, userId, action, resource, decision: 'ALLOWED' });
      return true;
    }

    // Missing token → block immediately
    if (!token) {
      await this.logger.log({
        agentId, userId, action, resource, decision: 'BLOCKED',
        error: 'No PermissionToken provided',
      });
      return false;
    }

    // Expired token
    if (Date.now() > token.expiresAt) {
      await this.logger.log({
        agentId, userId, action, resource, decision: 'BLOCKED',
        error: 'PermissionToken expired',
        tokenId: token.tokenId,
      });
      return false;
    }

    // Token scope mismatch
    if (token.action !== action || token.resource !== resource) {
      await this.logger.log({
        agentId, userId, action, resource, decision: 'BLOCKED',
        error: `Token scope mismatch: token is for ${token.action}:${token.resource}`,
        tokenId: token.tokenId,
      });
      return false;
    }

    // Verify Ed25519 signature
    const { signature, ...payload } = token;
    const valid = await verify(payload, signature, this.publicKeyJwk);
    if (!valid) {
      await this.logger.log({
        agentId, userId, action, resource, decision: 'BLOCKED',
        error: 'Invalid token signature',
        tokenId: token.tokenId,
      });
      return false;
    }

    await this.logger.log({
      agentId, userId, action, resource, decision: 'ALLOWED', tokenId: token.tokenId,
    });
    return true;
  }
}
```

---

## Step 20 — Create `packages/desktop-app/src/renderer/PermissionDialog.tsx`

Modal rendered by the Electron renderer process when the MCP server requests a sensitive action. Triggered via IPC.

```typescript
import { useEffect, useState } from 'react';
import type { PermissionAction } from '@logicbridge/shared';

interface PendingRequest {
  requestId: string;
  agentId: string;
  action: PermissionAction;
  resource: string;
}

const ACTION_LABELS: Record<PermissionAction, string> = {
  'file.read':       'Read file',
  'file.write':      'Write to file',
  'file.delete':     'Delete file',
  'network.egress':  'Make outbound network request',
  'process.spawn':   'Spawn a process',
  'clipboard.read':  'Read clipboard',
  'clipboard.write': 'Write to clipboard',
};

export function PermissionDialog() {
  const [request, setRequest] = useState<PendingRequest | null>(null);

  useEffect(() => {
    // Listen for permission requests from the main process via IPC
    const handler = (_: unknown, req: PendingRequest) => setRequest(req);
    window.electron.ipcRenderer.on('permission:request', handler);
    return () => { window.electron.ipcRenderer.removeListener('permission:request', handler); };
  }, []);

  if (!request) return null;

  const handleAllow = () => {
    window.electron.ipcRenderer.send('permission:response', {
      requestId: request.requestId,
      allowed: true,
    });
    setRequest(null);
  };

  const handleDeny = () => {
    window.electron.ipcRenderer.send('permission:response', {
      requestId: request.requestId,
      allowed: false,
    });
    setRequest(null);
  };

  return (
    // Overlay
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="perm-title"
      style={{
        position: 'fixed', inset: 0,
        background: 'rgba(0,0,0,0.6)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 9999,
      }}
    >
      <div
        style={{
          background: '#1e1e2e', color: '#cdd6f4',
          borderRadius: 12, padding: 24, maxWidth: 420, width: '90%',
          border: '1px solid #45475a',
        }}
      >
        <h2 id="perm-title" style={{ marginBottom: 8, fontSize: 16, fontWeight: 600 }}>
          Agent Permission Request
        </h2>
        <p style={{ fontSize: 13, color: '#bac2de', marginBottom: 16 }}>
          <strong>{request.agentId}</strong> wants to:
        </p>
        <div
          style={{
            background: '#181825', borderRadius: 8, padding: 12, marginBottom: 16,
            fontFamily: 'monospace', fontSize: 13,
          }}
        >
          <div style={{ marginBottom: 4 }}>
            <span style={{ color: '#cba6f7' }}>Action:</span>{' '}
            {ACTION_LABELS[request.action]}
          </div>
          <div>
            <span style={{ color: '#cba6f7' }}>Resource:</span>{' '}
            <span style={{ wordBreak: 'break-all' }}>{request.resource}</span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button
            onClick={handleDeny}
            style={{
              padding: '8px 20px', borderRadius: 8, border: '1px solid #f38ba8',
              background: 'transparent', color: '#f38ba8', cursor: 'pointer', fontSize: 14,
            }}
            aria-label="Deny this permission request"
          >
            Deny
          </button>
          <button
            onClick={handleAllow}
            style={{
              padding: '8px 20px', borderRadius: 8, border: 'none',
              background: '#a6e3a1', color: '#1e1e2e', cursor: 'pointer',
              fontWeight: 600, fontSize: 14,
            }}
            aria-label="Allow this permission request"
          >
            Allow
          </button>
        </div>
      </div>
    </div>
  );
}
```

---

## Step 21 — Create `packages/desktop-app/src/renderer/LogViewer.tsx`

Virtualized list using a simple `overflow-y: auto` scroll container. For large logs, swap the inner map with `react-window`.

```typescript
import { useEffect, useState } from 'react';
import type { AuditEvent } from '@logicbridge/shared';

const DECISION_COLOR: Record<string, string> = {
  ALLOWED: '#a6e3a1',
  BLOCKED: '#f38ba8',
  PENDING: '#f9e2af',
};

export function LogViewer() {
  const [events, setEvents] = useState<AuditEvent[]>([]);

  useEffect(() => {
    // Initial load
    void window.electron.ipcRenderer
      .invoke('audit:getRecent', 100)
      .then((data: AuditEvent[]) => setEvents(data));

    // Live updates: main process emits this on each new log entry
    const handler = (_: unknown, event: AuditEvent) =>
      setEvents((prev) => [event, ...prev].slice(0, 500));

    window.electron.ipcRenderer.on('audit:new', handler);
    return () => { window.electron.ipcRenderer.removeListener('audit:new', handler); };
  }, []);

  return (
    <section
      aria-label="Audit log"
      style={{ fontFamily: 'monospace', fontSize: 12, overflowY: 'auto', maxHeight: '80vh' }}
    >
      {events.length === 0 && (
        <p style={{ color: '#6c7086', padding: 16 }}>No audit events yet.</p>
      )}
      {events.map((e) => (
        <div
          key={e.eventId}
          style={{
            padding: '8px 12px',
            borderBottom: '1px solid #313244',
            display: 'grid',
            gridTemplateColumns: '180px 80px 120px 120px 1fr',
            gap: 8,
            alignItems: 'center',
          }}
        >
          <span style={{ color: '#6c7086' }}>{e.timestamp}</span>
          <span style={{ color: DECISION_COLOR[e.decision] ?? '#cdd6f4', fontWeight: 700 }}>
            {e.decision}
          </span>
          <span style={{ color: '#cba6f7' }}>{e.action}</span>
          <span style={{ color: '#89dceb' }}>{e.agentId}</span>
          <span
            style={{ color: '#bac2de', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            title={e.resource}
          >
            {e.resource}
          </span>
        </div>
      ))}
    </section>
  );
}
```

---

## Step 22 — Wire main process `packages/desktop-app/src/main/index.ts`

```typescript
import { app, BrowserWindow, ipcMain, powerMonitor } from 'electron';
import { join } from 'node:path';
import { PermissionBroker } from './PermissionBroker.js';
import { SandboxManager } from './SandboxManager.js';
import { TrayManager } from './TrayManager.js';
import { AuditLogger } from '../../mcp-server/src/security/AuditLogger.js'; // Shared instance via IPC

let mainWindow: BrowserWindow;
const broker = new PermissionBroker();
const logger = new AuditLogger();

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

app.whenReady().then(async () => {
  await broker.initialize();
  const sandbox = new SandboxManager(broker);
  await sandbox.initialize();

  await createWindow();

  const tray = new TrayManager(mainWindow);
  tray.initialize();

  // ── IPC: Permission request/response flow ──────────────────────────────────

  ipcMain.handle('permission:response', async (_event, payload: {
    requestId: string;
    allowed: boolean;
    action: string;
    resource: string;
    agentId: string;
    userId: string;
  }) => {
    if (payload.allowed) {
      const token = await broker.issueToken(
        payload.action as never, payload.resource, payload.agentId, payload.userId,
      );
      return token;
    }
    return null;
  });

  // ── IPC: Audit log reads ───────────────────────────────────────────────────

  ipcMain.handle('audit:getRecent', async (_event, limit: number) => {
    return logger.readRecent(limit);
  });

  // ── Handoff trigger (Phase 5) ──────────────────────────────────────────────
  powerMonitor.on('suspend', () => {
    mainWindow.webContents.send('system:suspend');
  });
});

app.on('window-all-closed', (e: Event) => e.preventDefault());
```

---

## Verification Checklist

```bash
pnpm --filter @logicbridge/desktop-app build
```

- [ ] Electron app launches and shows system tray icon
- [ ] `PermissionBroker.initialize()` runs: keypair generated in OS Keychain (check via Keychain Access on macOS / Credential Manager on Windows)
- [ ] Simulate a permission request: send `permission:request` IPC from DevTools → dialog appears with ALLOW/DENY
- [ ] Click ALLOW → `audit.log` entry shows `ALLOWED` with a `tokenId`
- [ ] Click DENY → `audit.log` entry shows `BLOCKED`
- [ ] `LogViewer` renders existing audit entries and updates live without page refresh
- [ ] Non-whitelisted outbound HTTP call from renderer → intercepted and cancelled by `SandboxManager`
- [ ] Localhost requests (`http://localhost:6333`) pass through without interception

---

## Output of Phase 3

```
packages/desktop-app/src/
├── main/
│   ├── index.ts              ✓  (Electron main process)
│   ├── TrayManager.ts        ✓  (system tray icon + menu)
│   ├── SandboxManager.ts     ✓  (network egress interceptor)
│   └── PermissionBroker.ts   ✓  (Ed25519 keypair, OS keychain)
└── renderer/
    ├── PermissionDialog.tsx  ✓  (ALLOW/DENY modal, WCAG-compliant color contrast)
    └── LogViewer.tsx         ✓  (live audit log viewer)

packages/mcp-server/src/security/
├── PermissionGate.ts         ✓  (Ed25519 token validation on every sensitive call)
└── AuditLogger.ts            ✓  (~/.logicbridge/audit.log JSONL appender)
```

**Next:** Phase 4 — The Moat (WCAG Accessibility Agent)
