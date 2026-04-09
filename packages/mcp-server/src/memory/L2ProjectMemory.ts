import { QdrantClient } from '@qdrant/js-client-rest';
import type { MemoryEntry, RecallContext } from '@logicbridge/shared';
import { embed, DIMENSIONS } from './embedder.js';

const QDRANT_URL = process.env['QDRANT_LOCAL_URL'] ?? 'http://localhost:6333';

function collectionName(projectId: string): string {
  return `l2_project_${projectId.replace(/[^a-z0-9]/gi, '_').toLowerCase()}`;
}

export class L2ProjectMemory {
  private readonly client = new QdrantClient({ url: QDRANT_URL });

  private async ensureCollection(projectId: string): Promise<void> {
    const name = collectionName(projectId);
    const { collections } = await this.client.getCollections();
    const exists = collections.some((c) => c.name === name);
    if (!exists) {
      await this.client.createCollection(name, {
        vectors: { size: DIMENSIONS, distance: 'Cosine' },
        optimizers_config: { default_segment_number: 2 },
        on_disk_payload: true,
      });
    }
  }

  async upsert(entry: MemoryEntry): Promise<void> {
    if (!entry.projectId) throw new Error('L2 entries require a projectId');
    await this.ensureCollection(entry.projectId);
    const vector = await embed(entry.content);
    await this.client.upsert(collectionName(entry.projectId), {
      wait: true,
      points: [
        {
          id: entry.id,
          vector,
          payload: {
            content: entry.content,
            tier: 'L2',
            projectId: entry.projectId,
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
    if (!ctx.projectId) return [];
    await this.ensureCollection(ctx.projectId);
    const vector = await embed(query);
    const results = await this.client.search(collectionName(ctx.projectId), {
      vector,
      limit: ctx.topK ?? 5,
      score_threshold: ctx.minScore ?? 0.7,
      filter: {
        must: [
          { key: 'projectId', match: { value: ctx.projectId } },
          { key: 'userId', match: { value: ctx.userId } },
        ],
      },
      with_payload: true,
    });

    return results.map((r) => ({
      id: String(r.id),
      content: String((r.payload as Record<string, unknown>)['content'] ?? ''),
      tier: 'L2' as const,
      ...(ctx.projectId != null ? { projectId: ctx.projectId } : {}),
      userId: ctx.userId,
      tags: ((r.payload as Record<string, unknown>)['tags'] as string[]) ?? [],
      createdAt: String((r.payload as Record<string, unknown>)['createdAt'] ?? ''),
      updatedAt: String((r.payload as Record<string, unknown>)['updatedAt'] ?? ''),
      score: r.score,
    }));
  }

  async delete(entryId: string, projectId: string): Promise<void> {
    await this.client.delete(collectionName(projectId), {
      wait: true,
      points: [entryId],
    });
  }
}
