import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import type { HandoffState } from '@logicbridge/shared';
import { deriveEncryptionKey, encrypt, decrypt } from './HandoffCrypto.js';
import type { MemoryOrchestrator } from '../memory/MemoryOrchestrator.js';

const S3_BUCKET = process.env['HANDOFF_S3_BUCKET'] ?? 'logicbridge-handoff';
const AWS_REGION = process.env['AWS_REGION'] ?? 'us-east-1';

export class HandoffSerializer {
  private readonly s3 = new S3Client({ region: AWS_REGION });

  constructor(
    private readonly memory: MemoryOrchestrator,
    private readonly privateKeyJwk: JsonWebKey,
  ) {}

  // ── Serialize ──────────────────────────────────────────────────────────────
  // Called on Electron 'suspend' event or when user clicks "Hand Off to Cloud"

  async serialize(sessionId: string, userId: string): Promise<string> {
    const l1Snapshot = this.memory.snapshotSession(sessionId);

    const state: HandoffState = {
      version: '1.0.0',
      sessionId,
      userId,
      createdAt: new Date().toISOString(),
      l1Snapshot,
      pendingTasks: this.memory.getTasks(sessionId),
    };

    const plaintext = JSON.stringify(state);
    const key = await deriveEncryptionKey(this.privateKeyJwk);
    const { iv, ciphertext } = await encrypt(plaintext, key);

    const s3Key = `handoffs/${userId}/${sessionId}/${Date.now()}.enc`;
    await this.s3.send(
      new PutObjectCommand({
        Bucket: S3_BUCKET,
        Key: s3Key,
        Body: JSON.stringify({ iv, ciphertext }),
        ContentType: 'application/json',
        ServerSideEncryption: 'AES256',
        Metadata: {
          'logicbridge-version': '1.0.0',
          'session-id': sessionId,
          'user-id': userId,
        },
      }),
    );

    return s3Key;
  }

  // ── Resume ─────────────────────────────────────────────────────────────────
  // Called at server startup on EC2 (or on local app re-launch)

  async resume(s3Key: string, sessionId: string): Promise<HandoffState> {
    const response = await this.s3.send(
      new GetObjectCommand({ Bucket: S3_BUCKET, Key: s3Key }),
    );

    const raw = await response.Body?.transformToString('utf-8');
    if (!raw) throw new Error('Empty handoff state from S3');

    const { iv, ciphertext } = JSON.parse(raw) as { iv: string; ciphertext: string };

    const key = await deriveEncryptionKey(this.privateKeyJwk);
    const plaintext = await decrypt(iv, ciphertext, key);
    const state = JSON.parse(plaintext) as HandoffState;

    // Restore L1 cache
    this.memory.restoreSession(sessionId, state.l1Snapshot);

    return state;
  }
}
