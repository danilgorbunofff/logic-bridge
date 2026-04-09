import { LRUCache } from 'lru-cache';
import type { MemoryEntry } from '@logicbridge/shared';

const SESSION_MAX = 10;
const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

type SessionCache = LRUCache<string, MemoryEntry>;

export class L1Cache {
  private readonly sessions = new Map<string, SessionCache>();

  private getOrCreateSession(sessionId: string): SessionCache {
    let cache = this.sessions.get(sessionId);
    if (!cache) {
      cache = new LRUCache<string, MemoryEntry>({
        max: SESSION_MAX,
        ttl: SESSION_TTL_MS,
        allowStale: false,
      });
      this.sessions.set(sessionId, cache);
    }
    return cache;
  }

  set(sessionId: string, entry: MemoryEntry): void {
    this.getOrCreateSession(sessionId).set(entry.id, entry);
  }

  get(sessionId: string, entryId: string): MemoryEntry | undefined {
    return this.getOrCreateSession(sessionId).get(entryId);
  }

  getAll(sessionId: string): MemoryEntry[] {
    const cache = this.sessions.get(sessionId);
    if (!cache) return [];
    return [...cache.values()];
  }

  search(sessionId: string, query: string, topK = 5): MemoryEntry[] {
    const entries = this.getAll(sessionId);
    const q = query.toLowerCase();
    return entries
      .filter((e) => e.content.toLowerCase().includes(q))
      .slice(0, topK);
  }

  clearSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  delete(sessionId: string, entryId: string): void {
    this.sessions.get(sessionId)?.delete(entryId);
  }

  snapshot(sessionId: string): MemoryEntry[] {
    return this.getAll(sessionId);
  }

  restore(sessionId: string, entries: MemoryEntry[]): void {
    const cache = this.getOrCreateSession(sessionId);
    for (const entry of entries) {
      cache.set(entry.id, entry);
    }
  }
}
