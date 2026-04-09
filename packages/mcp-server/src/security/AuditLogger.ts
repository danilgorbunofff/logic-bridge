import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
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

  /** Read the last N events (used by LogViewer and AuditLogs page). */
  async readRecent(limit = 100): Promise<AuditEvent[]> {
    if (!existsSync(LOG_PATH)) return [];
    const raw = await readFile(LOG_PATH, 'utf-8');
    const lines = raw.trim().split('\n').filter(Boolean);
    return lines
      .slice(-limit)
      .map((line) => JSON.parse(line) as AuditEvent)
      .reverse(); // newest first
  }
}
