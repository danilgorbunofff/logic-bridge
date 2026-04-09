import { v4 as uuidv4 } from 'uuid';
import type { MemoryEntry, MemoryTier, PendingTask, RecallContext } from '@logicbridge/shared';
import { L1Cache } from './L1Cache.js';
import { L2ProjectMemory } from './L2ProjectMemory.js';
import { L3GlobalKnowledge } from './L3GlobalKnowledge.js';

export class MemoryOrchestrator {
  private readonly l1 = new L1Cache();
  private readonly l2 = new L2ProjectMemory();
  private readonly l3 = new L3GlobalKnowledge();
  private readonly pendingTasks = new Map<string, PendingTask[]>();

  async recall(query: string, ctx: RecallContext): Promise<MemoryEntry[]> {
    const tiers = ctx.tiers ?? ['L1', 'L2', 'L3'];
    const results: MemoryEntry[] = [];

    if (tiers.includes('L1') && ctx.sessionId) {
      const l1Hits = this.l1.search(ctx.sessionId, query, ctx.topK ?? 5);
      results.push(...l1Hits);
    }

    if (results.length >= (ctx.topK ?? 5)) {
      return results.slice(0, ctx.topK ?? 5);
    }

    if (tiers.includes('L2') && ctx.projectId) {
      const l2Hits = await this.l2.search(query, ctx);
      if (l2Hits[0] && ctx.sessionId) {
        this.l1.set(ctx.sessionId, { ...l2Hits[0], tier: 'L1' });
      }
      results.push(...l2Hits);
    }

    if (results.length >= (ctx.topK ?? 5)) {
      return results.slice(0, ctx.topK ?? 5);
    }

    if (tiers.includes('L3')) {
      const l3Hits = await this.l3.search(query, ctx);
      results.push(...l3Hits);
    }

    return results
      .sort((a, b) => (b.score ?? 1) - (a.score ?? 1))
      .slice(0, ctx.topK ?? 5);
  }

  async remember(
    content: string,
    tier: MemoryTier,
    metadata: Omit<MemoryEntry, 'id' | 'content' | 'tier' | 'createdAt' | 'updatedAt'>,
  ): Promise<MemoryEntry> {
    const now = new Date().toISOString();
    const entry: MemoryEntry = {
      id: uuidv4(),
      content,
      tier,
      createdAt: now,
      updatedAt: now,
      ...metadata,
    };

    if (tier === 'L1') {
      if (!entry.sessionId) throw new Error('L1 entries require a sessionId');
      this.l1.set(entry.sessionId, entry);
    } else if (tier === 'L2') {
      if (entry.sessionId) this.l1.set(entry.sessionId, { ...entry, tier: 'L1' });
      await this.l2.upsert(entry);
    } else if (tier === 'L3') {
      if (entry.sessionId) this.l1.set(entry.sessionId, { ...entry, tier: 'L1' });
      if (entry.projectId) await this.l2.upsert({ ...entry, tier: 'L2' });
      await this.l3.upsert(entry);
    }

    return entry;
  }

  async forget(
    entryId: string,
    ctx: { sessionId?: string; projectId?: string; userId: string },
  ): Promise<void> {
    if (ctx.sessionId) this.l1.delete(ctx.sessionId, entryId);
    if (ctx.projectId) await this.l2.delete(entryId, ctx.projectId);
    await this.l3.delete(entryId, ctx.userId);
  }

  snapshotSession(sessionId: string): MemoryEntry[] {
    return this.l1.snapshot(sessionId);
  }

  restoreSession(sessionId: string, entries: MemoryEntry[]): void {
    this.l1.restore(sessionId, entries);
  }

  addTask(sessionId: string, task: PendingTask): void {
    const tasks = this.pendingTasks.get(sessionId) ?? [];
    tasks.push(task);
    this.pendingTasks.set(sessionId, tasks);
  }

  getTasks(sessionId: string): PendingTask[] {
    return this.pendingTasks.get(sessionId) ?? [];
  }
}
