import type { Network } from './edge-router';

export interface EdgeMiniflare {
  readonly ready: Promise<URL>;
  dispose(): Promise<void>;
}

export interface MiniflareModule {
  Miniflare: new (options: Record<string, unknown>) => EdgeMiniflare;
  fetch: Network;
}

export async function loadMiniflare(): Promise<MiniflareModule> {
  return (await import('miniflare')) as unknown as MiniflareModule;
}
