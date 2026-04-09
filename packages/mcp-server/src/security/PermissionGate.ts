import type { PermissionToken, PermissionAction } from '@logicbridge/shared';
import type { webcrypto } from 'node:crypto';
import { verify } from '@logicbridge/shared';
import type { AuditLogger } from './AuditLogger.js';

/** Actions that require an explicit user-signed token. */
const SENSITIVE_ACTIONS: PermissionAction[] = [
  'file.read', 'file.write', 'file.delete',
  'network.egress', 'process.spawn',
  'clipboard.read', 'clipboard.write',
];

export class PermissionGate {
  constructor(
    private readonly logger: AuditLogger,
    private readonly publicKeyJwk: webcrypto.JsonWebKey,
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
