import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { HandoffSerializer } from '../handoff/HandoffSerializer.js';

export function registerHandoffTools(server: McpServer, handoff: HandoffSerializer): void {

  // ── handoff_serialize ──────────────────────────────────────────────────────
  server.tool(
    'handoff_serialize',
    'Serialize the current agent session state (L1 memory snapshot + pending tasks) ' +
    'and upload it encrypted to S3. Returns the S3 key for later resumption. ' +
    'Call this before ending a long-running task or when the user signals they are closing their laptop.',
    {
      sessionId: z.string().uuid(),
      userId: z.string().uuid(),
    },
    async (args) => {
      try {
        const s3Key = await handoff.serialize(args.sessionId, args.userId);
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              success: true,
              s3Key,
              message: 'Session state encrypted and uploaded to S3. ' +
                'Provide this key to handoff_resume on the cloud VM to continue.',
            }),
          }],
        };
      } catch (err: unknown) {
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({ error: String(err) }),
          }],
          isError: true,
        };
      }
    },
  );

  // ── handoff_resume ─────────────────────────────────────────────────────────
  server.tool(
    'handoff_resume',
    'Download and decrypt a previously serialized session state from S3 and restore it ' +
    'into the active memory system. Call this after starting the MCP server on a cloud VM.',
    {
      s3Key: z.string().min(1).describe('The S3 object key returned by handoff_serialize'),
      sessionId: z.string().uuid().describe('The session ID to restore into'),
    },
    async (args) => {
      try {
        const state = await handoff.resume(args.s3Key, args.sessionId);
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              success: true,
              restoredEntries: state.l1Snapshot.length,
              pendingTasks: state.pendingTasks.length,
              originalSessionId: state.sessionId,
              createdAt: state.createdAt,
            }),
          }],
        };
      } catch (err: unknown) {
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({ error: String(err) }),
          }],
          isError: true,
        };
      }
    },
  );
}
