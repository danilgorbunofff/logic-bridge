import { S3Client, ListObjectsV2Command } from '@aws-sdk/client-s3';
import type { HandoffState } from '@logicbridge/shared';
import type { HandoffSerializer } from './HandoffSerializer.js';

const S3_BUCKET = process.env['HANDOFF_S3_BUCKET'] ?? 'logicbridge-handoff';
const AWS_REGION = process.env['AWS_REGION'] ?? 'us-east-1';

export class ResumeAgent {
  private readonly s3 = new S3Client({ region: AWS_REGION });

  constructor(private readonly handoff: HandoffSerializer) {}

  async resume(userId: string, sessionId: string): Promise<HandoffState> {
    const prefix = `handoffs/${userId}/${sessionId}/`;
    const response = await this.s3.send(
      new ListObjectsV2Command({
        Bucket: S3_BUCKET,
        Prefix: prefix,
      }),
    );

    const objects = response.Contents ?? [];
    if (objects.length === 0) {
      throw new Error(`No handoff state found for ${prefix}`);
    }

    // Sort by LastModified descending to pick the latest
    objects.sort((a, b) => {
      const ta = a.LastModified?.getTime() ?? 0;
      const tb = b.LastModified?.getTime() ?? 0;
      return tb - ta;
    });

    const latestKey = objects[0]!.Key;
    if (!latestKey) {
      throw new Error(`S3 object missing key for ${prefix}`);
    }

    return this.handoff.resume(latestKey, sessionId);
  }

  static async startIfCloudMode(handoff: HandoffSerializer): Promise<void> {
    const isCloud = process.env['CLOUD_MODE'] === '1';
    const sessionId = process.env['CLOUD_RESUME_SESSION_ID'];
    const userId = process.env['CLOUD_RESUME_USER_ID'];

    if (!isCloud || !sessionId || !userId) return;

    const agent = new ResumeAgent(handoff);
    try {
      const state = await agent.resume(userId, sessionId);
      process.stderr.write(
        `[LogicBridge ResumeAgent] Restored session ${state.sessionId} ` +
        `(${state.l1Snapshot.length} L1 entries, ${state.pendingTasks.length} pending tasks)\n`,
      );
    } catch (err) {
      process.stderr.write(
        `[LogicBridge ResumeAgent] Failed to resume: ${String(err)}\n`,
      );
    }
  }
}
