import { app, session, nativeImage, Tray, Menu, ipcMain, powerMonitor, BrowserWindow } from "electron";
import { request, createServer } from "node:http";
import { join } from "node:path";
import { v4 } from "uuid";
import keytar from "keytar";
import { generateKeyPair, sign, verify } from "@logicbridge/shared";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { AuditLogger } from "@logicbridge/mcp-server/security/AuditLogger";
import __cjs_mod__ from "node:module";
const __filename = import.meta.filename;
const __dirname = import.meta.dirname;
const require2 = __cjs_mod__.createRequire(import.meta.url);
const KEYCHAIN_SERVICE = "logicbridge";
const KEYCHAIN_ACCOUNT_PRIVATE = "ed25519-private-key";
const KEYCHAIN_ACCOUNT_PUBLIC = "ed25519-public-key";
const TOKEN_TTL_MS = 6e4;
const LOGICBRIDGE_DIR = join(homedir(), ".logicbridge");
const PUBLIC_KEY_PATH = join(LOGICBRIDGE_DIR, "public-key.json");
class PermissionBroker {
  publicKeyJwk = null;
  privateKeyJwk = null;
  // ── Initialization ──────────────────────────────────────────────────────────
  async initialize() {
    const storedPrivate = await keytar.getPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_PRIVATE);
    const storedPublic = await keytar.getPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_PUBLIC);
    if (storedPrivate && storedPublic) {
      this.privateKeyJwk = JSON.parse(storedPrivate);
      this.publicKeyJwk = JSON.parse(storedPublic);
    } else {
      const { publicKeyJwk, privateKeyJwk } = await generateKeyPair();
      await keytar.setPassword(
        KEYCHAIN_SERVICE,
        KEYCHAIN_ACCOUNT_PRIVATE,
        JSON.stringify(privateKeyJwk)
      );
      await keytar.setPassword(
        KEYCHAIN_SERVICE,
        KEYCHAIN_ACCOUNT_PUBLIC,
        JSON.stringify(publicKeyJwk)
      );
      this.publicKeyJwk = publicKeyJwk;
      this.privateKeyJwk = privateKeyJwk;
    }
    await mkdir(LOGICBRIDGE_DIR, { recursive: true });
    await writeFile(PUBLIC_KEY_PATH, JSON.stringify(this.publicKeyJwk, null, 2), "utf-8");
  }
  // ── Token Issuance (called by the user clicking ALLOW in PermissionDialog) ──
  async issueToken(action, resource, agentId, userId) {
    if (!this.privateKeyJwk) throw new Error("PermissionBroker not initialized");
    const now = Date.now();
    const payload = {
      tokenId: v4(),
      issuedAt: now,
      expiresAt: now + TOKEN_TTL_MS,
      action,
      resource,
      agentId,
      userId
    };
    const signature = await sign(payload, this.privateKeyJwk);
    return { ...payload, signature };
  }
  // ── Token Verification (called by SandboxManager for network egress) ────────
  async verifyToken(token) {
    if (!this.publicKeyJwk) return false;
    if (Date.now() > token.expiresAt) return false;
    const { signature, ...payload } = token;
    return verify(payload, signature, this.publicKeyJwk);
  }
  getPublicKeyJwk() {
    if (!this.publicKeyJwk) throw new Error("PermissionBroker not initialized");
    return this.publicKeyJwk;
  }
}
class SandboxManager {
  constructor(broker2) {
    this.broker = broker2;
    this.whitelistPath = join(app.getPath("userData"), "whitelist.json");
  }
  whitelist = { domains: [] };
  whitelistPath;
  async initialize() {
    await this.loadWhitelist();
    this.installNetworkInterceptor();
  }
  async loadWhitelist() {
    try {
      const raw = await readFile(this.whitelistPath, "utf-8");
      this.whitelist = JSON.parse(raw);
    } catch {
      this.whitelist = { domains: ["localhost", "127.0.0.1"] };
      await this.saveWhitelist();
    }
  }
  async saveWhitelist() {
    await writeFile(this.whitelistPath, JSON.stringify(this.whitelist, null, 2), "utf-8");
  }
  /** Block all outbound requests not in the whitelist or lacking a valid token. */
  installNetworkInterceptor() {
    session.defaultSession.webRequest.onBeforeSendHeaders(
      { urls: ["<all_urls>"] },
      (details, callback) => {
        const url = new URL(details.url);
        if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
          callback({ requestHeaders: details.requestHeaders });
          return;
        }
        if (this.whitelist.domains.includes(url.hostname)) {
          callback({ requestHeaders: details.requestHeaders });
          return;
        }
        const rawToken = details.requestHeaders["X-Permission-Token"];
        if (rawToken) {
          try {
            const token = JSON.parse(
              typeof rawToken === "string" ? rawToken : rawToken
            );
            void this.broker.verifyToken(token).then((valid) => {
              if (valid && token.action === "network.egress" && token.resource === url.hostname) {
                callback({ requestHeaders: details.requestHeaders });
              } else {
                callback({ cancel: true });
              }
            });
            return;
          } catch {
          }
        }
        callback({ cancel: true });
      }
    );
  }
  async addToWhitelist(domain) {
    if (!this.whitelist.domains.includes(domain)) {
      this.whitelist.domains.push(domain);
      await this.saveWhitelist();
    }
  }
}
class TrayManager {
  constructor(mainWindow2) {
    this.mainWindow = mainWindow2;
  }
  tray = null;
  initialize() {
    const iconPath = join(__dirname, "../../resources/tray-icon.png");
    const icon = nativeImage.createFromPath(iconPath);
    this.tray = new Tray(icon.resize({ width: 16, height: 16 }));
    this.tray.setToolTip("LogicBridge — Active");
    this.updateContextMenu("idle");
  }
  updateContextMenu(status) {
    const statusLabel = {
      idle: "● Idle",
      active: "⚡ Agent Active",
      blocked: "⛔ Action Blocked"
    }[status];
    const menu = Menu.buildFromTemplate([
      { label: statusLabel, enabled: false },
      { type: "separator" },
      {
        label: "Open Dashboard",
        click: () => {
          this.mainWindow.show();
          this.mainWindow.webContents.send("navigate", "/");
        }
      },
      {
        label: "Audit Log",
        click: () => {
          this.mainWindow.show();
          this.mainWindow.webContents.send("navigate", "/logs");
        }
      },
      { type: "separator" },
      {
        label: "Quit LogicBridge",
        click: () => app.quit()
      }
    ]);
    if (this.tray) {
      this.tray.setContextMenu(menu);
    }
  }
}
let mainWindow;
const broker = new PermissionBroker();
const logger = new AuditLogger();
const pendingRequests = /* @__PURE__ */ new Map();
async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    show: false,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false
      // Zero-Trust: renderer has no direct Node access
    }
  });
  mainWindow.on("close", (e) => {
    e.preventDefault();
    mainWindow.hide();
  });
  if (process.env["ELECTRON_RENDERER_URL"]) {
    await mainWindow.loadURL(process.env["ELECTRON_RENDERER_URL"]);
  } else {
    await mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}
function startPermissionServer() {
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/permission") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk.toString();
      });
      req.on("end", () => {
        try {
          const parsed = JSON.parse(body);
          const requestId = v4();
          mainWindow.show();
          mainWindow.webContents.send("permission:request", {
            requestId,
            agentId: parsed.agentId,
            action: parsed.action,
            resource: parsed.resource
          });
          const timeout = setTimeout(() => {
            pendingRequests.delete(requestId);
            res.writeHead(408, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Permission request timed out" }));
          }, 12e4);
          pendingRequests.set(requestId, {
            resolve: (token) => {
              clearTimeout(timeout);
              pendingRequests.delete(requestId);
              if (token) {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ token }));
              } else {
                res.writeHead(403, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Permission denied by user" }));
              }
            },
            action: parsed.action,
            resource: parsed.resource,
            agentId: parsed.agentId,
            userId: parsed.userId
          });
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid request body" }));
        }
      });
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    }
  });
  server.listen(3003, "127.0.0.1", () => {
    process.stderr.write("[LogicBridge] Permission server listening on http://127.0.0.1:3003\n");
  });
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      process.stderr.write("[LogicBridge] Warning: Port 3003 in use, permission server not started\n");
    } else {
      process.stderr.write(`[LogicBridge] Permission server error: ${err.message}
`);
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
  ipcMain.on("permission:response", async (_event, payload) => {
    const pending = pendingRequests.get(payload.requestId);
    if (!pending) return;
    if (payload.allowed) {
      const token = await broker.issueToken(
        pending.action,
        pending.resource,
        pending.agentId,
        pending.userId
      );
      await logger.log({
        agentId: pending.agentId,
        userId: pending.userId,
        action: pending.action,
        resource: pending.resource,
        decision: "ALLOWED",
        tokenId: token.tokenId
      });
      mainWindow.webContents.send("audit:new", {
        eventId: token.tokenId,
        timestamp: (/* @__PURE__ */ new Date()).toISOString(),
        agentId: pending.agentId,
        userId: pending.userId,
        action: pending.action,
        resource: pending.resource,
        decision: "ALLOWED",
        tokenId: token.tokenId
      });
      tray.updateContextMenu("active");
      pending.resolve(token);
    } else {
      await logger.log({
        agentId: pending.agentId,
        userId: pending.userId,
        action: pending.action,
        resource: pending.resource,
        decision: "BLOCKED",
        error: "User denied permission"
      });
      mainWindow.webContents.send("audit:new", {
        eventId: v4(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString(),
        agentId: pending.agentId,
        userId: pending.userId,
        action: pending.action,
        resource: pending.resource,
        decision: "BLOCKED",
        error: "User denied permission"
      });
      tray.updateContextMenu("blocked");
      pending.resolve(null);
    }
  });
  ipcMain.handle("audit:getRecent", async (_event, limit) => {
    return logger.readRecent(limit);
  });
  powerMonitor.on("suspend", () => {
    mainWindow.webContents.send("system:suspend");
    const payload = JSON.stringify({
      sessionId: "00000000-0000-0000-0000-000000000000",
      // placeholder session
      userId: "00000000-0000-0000-0000-000000000000"
    });
    const req = request(
      {
        hostname: "127.0.0.1",
        port: 3001,
        path: "/handoff/serialize",
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
        timeout: 1e4
      },
      () => {
      }
    );
    req.on("error", () => {
    });
    req.write(payload);
    req.end();
  });
  ipcMain.handle("handoff:trigger", async (_event, payload) => {
    const body = JSON.stringify(payload);
    return new Promise((resolve) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: 3001,
          path: "/handoff/serialize",
          method: "POST",
          headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
          timeout: 3e4
        },
        (res) => {
          let data = "";
          res.on("data", (chunk) => {
            data += chunk.toString();
          });
          res.on("end", () => {
            try {
              const parsed = JSON.parse(data);
              resolve({ success: parsed.success });
            } catch {
              resolve({ success: false, error: "Invalid response from MCP server" });
            }
          });
        }
      );
      req.on("error", (err) => {
        resolve({ success: false, error: err.message });
      });
      req.on("timeout", () => {
        req.destroy();
        resolve({ success: false, error: "Timeout" });
      });
      req.write(body);
      req.end();
    });
  });
});
app.on("window-all-closed", () => {
});
