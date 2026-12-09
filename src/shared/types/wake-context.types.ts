/**
 * Wake-Up Context Types
 * Compact initialization context for cold-starting AI agents.
 * Inspired by mempalace's L0/L1 layer system.
 *
 * L0 (Identity, ~100 tokens): Fixed persona/project description
 * L1 (Essential Story, ~500-800 tokens): Auto-generated from top-importance memories
 *
 * Total wake-up cost: ~600-900 tokens, leaving 95%+ context for conversation.
 */

export type ContextLayerLevel = 'L0' | 'L1';

export interface ContextLayer {
  level: ContextLayerLevel;
  content: string;
  tokenEstimate: number;
  generatedAt: number;
}

export interface WakeHint {
  id: string;
  content: string;
  importance: number;
  room: string;
  sourceReflectionId?: string;
  sourceSessionId?: string;
  createdAt: number;
  lastUsed: number;
  usageCount: number;
  review?: {
    shownIn30Days: number;
    historyStartedAt: number;
    sourceStatus: 'matches' | 'changed' | 'unknown';
    sourceFiles: string[];
    suggestion?: 'source changed' | 'never shown';
  };
}

export function normalizeWakeHintContent(content: string): string {
  return content.toLowerCase().trim().replace(/\s+/g, ' ');
}

/**
 * Hints older than this are no longer shown at session start or in the project brief. They are not deleted and stay
 * on the Memory page.
 */
export const WAKE_HINT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function isWakeHintFresh(createdAt: number, now: number = Date.now()): boolean {
  return createdAt >= now - WAKE_HINT_MAX_AGE_MS;
}

export interface WakeContext {
  identity: ContextLayer;
  essentialStory: ContextLayer;
  totalTokens: number;
  wing?: string;
  generatedAt: number;
}

export interface WakeContextConfig {
  l0MaxTokens: number;
  l1MaxTokens: number;
  l1MaxHints: number;
  l1SnippetMaxChars: number;
  regenerateIntervalMs: number;
}

export const DEFAULT_WAKE_CONTEXT_CONFIG: WakeContextConfig = {
  l0MaxTokens: 100,
  l1MaxTokens: 800,
  l1MaxHints: 15,
  l1SnippetMaxChars: 200,
  regenerateIntervalMs: 5 * 60 * 1000,
};
