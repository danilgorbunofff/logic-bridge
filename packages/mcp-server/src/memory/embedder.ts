import { pipeline } from '@huggingface/transformers';
import type { FeatureExtractionPipeline } from '@huggingface/transformers';

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
const DIMENSIONS = 384;

let instance: FeatureExtractionPipeline | null = null;

async function getEmbedder(): Promise<FeatureExtractionPipeline> {
  if (!instance) {
    // @ts-expect-error — pipeline() union type too complex for TS to resolve
    instance = await pipeline('feature-extraction', MODEL_ID, {
      dtype: 'q8',
      device: 'cpu',
    }) as FeatureExtractionPipeline;
  }
  return instance;
}

export async function embed(text: string): Promise<number[]> {
  const embedder = await getEmbedder();
  const output = await embedder(text, { pooling: 'mean', normalize: true });
  return Array.from(output.data as Float32Array);
}

export { DIMENSIONS };
