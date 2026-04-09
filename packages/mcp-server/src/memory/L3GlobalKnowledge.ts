import { QdrantClient } from '@qdrant/js-client-rest';
import type { MemoryEntry, RecallContext } from '@logicbridge/shared';
import { embed, DIMENSIONS } from './embedder.js';

function collectionName(userId: string): string {
  return `l3_global_${userId.replace(/[^a-z0-9]/gi, '_').toLowerCase()}`;
}

export class L3GlobalKnowledge {
  private readonly client: QdrantClient;

  constructor() {
    const url = process.env['QDRANT_CLOUD_URL'];
    const apiKey = process.env['QDRANT_CLOUD_API_KEY'];
    this.client = url && apiKey
      ? new QdrantClient({ url, apiKey })
      : new QdrantClient({ url: process.env['QDRANT_LOCAL_URL'] ?? 'http://localhost:6333' });
  }

  private async ensureCollection(userId: string): Promise<void> {
    const name = collectionName(userId);
    const { collections } = await this.client.getCollections();
    const exists = collections.some((c) => c.name === name);
    if (!exists) {
      await this.client.createCollection(name, {
        vectors: { size: DIMENSIONS, distance: 'Cosine' },
        on_disk_payload: true,
      });
    }
  }

  async upsert(entry: MemoryEntry): Promise<void> {
    await this.ensureCollection(entry.userId);
    const vector = await embed(entry.content);
    await this.client.upsert(collectionName(entry.userId), {
      wait: true,
      points: [
        {
          id: entry.id,
          vector,
          payload: {
            content: entry.content,
            tier: 'L3',
            userId: entry.userId,
            tags: entry.tags,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
          },
        },
      ],
    });
  }

  async search(query: string, ctx: RecallContext): Promise<MemoryEntry[]> {
    await this.ensureCollection(ctx.userId);
    const vector = await embed(query);
    const results = await this.client.search(collectionName(ctx.userId), {
      vector,
      limit: ctx.topK ?? 5,
      score_threshold: ctx.minScore ?? 0.65,
      filter: {
        must: [{ key: 'userId', match: { value: ctx.userId } }],
      },
      with_payload: true,
    });

    return results.map((r) => ({
      id: String(r.id),
      content: String((r.payload as Record<string, unknown>)['content'] ?? ''),
      tier: 'L3' as const,
      userId: ctx.userId,
      tags: ((r.payload as Record<string, unknown>)['tags'] as string[]) ?? [],
      createdAt: String((r.payload as Record<string, unknown>)['createdAt'] ?? ''),
      updatedAt: String((r.payload as Record<string, unknown>)['updatedAt'] ?? ''),
      score: r.score,
    }));
  }

  async delete(entryId: string, userId: string): Promise<void> {
    await this.client.delete(collectionName(userId), {
      wait: true,
      points: [entryId],
    });
  }
}
