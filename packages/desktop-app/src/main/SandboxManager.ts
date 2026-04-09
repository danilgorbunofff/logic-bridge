import { session } from 'electron';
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
      // First run — start with localhost only
      this.whitelist = { domains: ['localhost', '127.0.0.1'] };
      await this.saveWhitelist();
    }
  }

  private async saveWhitelist(): Promise<void> {
    await writeFile(this.whitelistPath, JSON.stringify(this.whitelist, null, 2), 'utf-8');
  }

  /** Block all outbound requests not in the whitelist or lacking a valid token. */
  private installNetworkInterceptor(): void {
    session.defaultSession.webRequest.onBeforeSendHeaders(
      { urls: ['<all_urls>'] },
      (details, callback) => {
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
            const token: PermissionToken = JSON.parse(
              typeof rawToken === 'string' ? rawToken : rawToken,
            ) as PermissionToken;
            void this.broker.verifyToken(token).then((valid) => {
              if (
                valid &&
                token.action === 'network.egress' &&
                token.resource === url.hostname
              ) {
                callback({ requestHeaders: details.requestHeaders });
              } else {
                callback({ cancel: true });
              }
            });
            return;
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
