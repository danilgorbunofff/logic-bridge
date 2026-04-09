import keytar from 'keytar';
import type { PermissionToken, PermissionAction } from '@logicbridge/shared';
import { generateKeyPair, sign, verify } from '@logicbridge/shared';
import { v4 as uuidv4 } from 'uuid';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

const KEYCHAIN_SERVICE = 'logicbridge';
const KEYCHAIN_ACCOUNT_PRIVATE = 'ed25519-private-key';
const KEYCHAIN_ACCOUNT_PUBLIC = 'ed25519-public-key';

const TOKEN_TTL_MS = 60_000; // Tokens expire after 60 seconds

const LOGICBRIDGE_DIR = join(homedir(), '.logicbridge');
const PUBLIC_KEY_PATH = join(LOGICBRIDGE_DIR, 'public-key.json');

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
        KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_PRIVATE, JSON.stringify(privateKeyJwk),
      );
      await keytar.setPassword(
        KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_PUBLIC, JSON.stringify(publicKeyJwk),
      );
      this.publicKeyJwk = publicKeyJwk;
      this.privateKeyJwk = privateKeyJwk;
    }

    // Write public key to ~/.logicbridge/public-key.json so the MCP server can read it
    await mkdir(LOGICBRIDGE_DIR, { recursive: true });
    await writeFile(PUBLIC_KEY_PATH, JSON.stringify(this.publicKeyJwk, null, 2), 'utf-8');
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

  // ── Token Verification (called by SandboxManager for network egress) ────────

  async verifyToken(token: PermissionToken): Promise<boolean> {
    if (!this.publicKeyJwk) return false;
    if (Date.now() > token.expiresAt) return false;
    const { signature, ...payload } = token;
    return verify(payload, signature, this.publicKeyJwk);
  }

  getPublicKeyJwk(): JsonWebKey {
    if (!this.publicKeyJwk) throw new Error('PermissionBroker not initialized');
    return this.publicKeyJwk;
  }
}
