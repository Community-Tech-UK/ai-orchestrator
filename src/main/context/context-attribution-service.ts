/**
 * WS8 context attribution — "what is consuming this instance's context
 * window, by source".
 *
 * Computes an on-demand per-instance breakdown using the SAME char-heuristic
 * estimator family the compactor uses (`shared/utils/token-estimate`), so the
 * panel and the compaction machinery agree. Values are estimates and are
 * labelled as such in the UI; the provider-owned system prompt is not
 * observable from AIO and is left inside the `other` remainder, which is only
 * reported when the aggregate occupancy is known (never fabricated).
 *
 * Read-only observability: computed on demand from data AIO already holds
 * (instruction stack, injected MCP tool tables, the instance output buffer).
 * Nothing here changes what is sent to any provider.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { COMPUTER_USE_MCP_SERVER_NAME } from '../desktop-gateway/desktop-mcp-config';
import { nativeOwnedInstructionPaths } from '../core/config/native-instruction-ownership';
import type { InstructionSourceKind, InstructionSourceScope } from '../../shared/types/instruction-source.types';
import type { Instance, OutputMessage } from '../../shared/types/instance.types';
import type {
  ContextAttributionBucket,
  ContextAttributionDetail,
  ContextAttributionReport,
} from '../../shared/types/context-attribution.types';
import { estimateTokens } from '../../shared/utils/token-estimate';
import type { McpServerToolDefinition } from '../mcp/mcp-server-tools';
import { getLogger } from '../logging/logger';
import { getBrowserToolRevealStore } from '../browser-gateway/browser-tool-reveal-store';

const logger = getLogger('ContextAttribution');

const DETAIL_LIMIT = 6;

/** Which MCP tool groups are injected for this instance (handler-derived). */
export type OrchestratorAttributionMode = boolean | 'eager' | 'deferred' | 'stable' | 'off';

export interface McpInjectionProfile {
  /** 'off' when no browser gateway is injected (e.g. remote instance). */
  browserGateway: 'eager' | 'deferred' | 'stable' | 'off';
  /** `true` means eager (legacy); `false` means off. */
  orchestratorTools: OrchestratorAttributionMode;
  codemem: boolean;
  computerUse: boolean;
}

export interface ContextAttributionInput {
  instance: Pick<
    Instance,
    'id' | 'workingDirectory' | 'outputBuffer' | 'contextUsage'
  > & {
    provider?: Instance['provider'];
    /** Missing is treated as a local session. */
    executionLocation?: Instance['executionLocation'];
  };
  mcpProfile: McpInjectionProfile;
}

interface InstructionStackLike {
  sources: {
    path: string;
    kind?: InstructionSourceKind;
    scope?: InstructionSourceScope;
    loaded: boolean;
    applied: boolean;
  }[];
}

export interface ContextAttributionDeps {
  resolveInstructionStack(params: { workingDirectory: string }): Promise<InstructionStackLike>;
  readFile(path: string): Promise<string>;
  createBrowserTools(): McpServerToolDefinition[];
  createDeferredBrowserTools(): McpServerToolDefinition[];
  createStableBrowserTools(): McpServerToolDefinition[];
  createOrchestratorTools(): McpServerToolDefinition[];
  createDeferredOrchestratorTools(): McpServerToolDefinition[];
  createStableOrchestratorTools(): McpServerToolDefinition[];
  createCodememTools(): McpServerToolDefinition[];
  createComputerUseTools(): McpServerToolDefinition[];
  getBrowserRevealed(instanceId: string): string[] | null;
}

function defaultDeps(): ContextAttributionDeps {
  /* eslint-disable @typescript-eslint/no-require-imports */
  // Lazy requires keep this module import-light; the heavy tool tables load
  // only when the panel is actually opened.
  const fs = require('node:fs/promises') as typeof import('node:fs/promises');
  const resolver = require('../core/config/instruction-resolver') as typeof import('../core/config/instruction-resolver');
  const browser = require('../browser-gateway/browser-mcp-tools') as typeof import('../browser-gateway/browser-mcp-tools');
  const stable = require('../browser-gateway/browser-mcp-stable-tools') as typeof import('../browser-gateway/browser-mcp-stable-tools');
  const deferral = require('../browser-gateway/browser-mcp-deferral') as typeof import('../browser-gateway/browser-mcp-deferral');
  const orchestrator = require('../mcp/orchestrator-tools-mcp-forwarder') as typeof import('../mcp/orchestrator-tools-mcp-forwarder');
  const orchDeferral = require('../mcp/orchestrator-mcp-deferral') as typeof import('../mcp/orchestrator-mcp-deferral');
  const orchStable = require('../mcp/orchestrator-mcp-stable-tools') as typeof import('../mcp/orchestrator-mcp-stable-tools');
  const codemem = require('../codemem/codemem-mcp-forwarder') as typeof import('../codemem/codemem-mcp-forwarder');
  const desktop = require('../desktop-gateway/desktop-mcp-tools') as typeof import('../desktop-gateway/desktop-mcp-tools');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const noopClient = { call: async () => ({}) };
  return {
    resolveInstructionStack: (params) => resolver.resolveInstructionStack(params),
    readFile: (filePath) => fs.readFile(filePath, 'utf-8'),
    createBrowserTools: () => browser.createBrowserMcpTools(noopClient),
    createStableBrowserTools: () => stable.createStableBrowserMcpTools(noopClient),
    createDeferredBrowserTools: () =>
      deferral
        .createDeferredBrowserMcpTools(noopClient, { onReveal: () => undefined })
        .filter((tool) => !tool.hidden),
    createOrchestratorTools: () => orchestrator.createOrchestratorToolsForwarderTools(noopClient),
    createDeferredOrchestratorTools: () =>
      orchDeferral
        .createDeferredOrchestratorTools(
          orchestrator.createOrchestratorToolsForwarderTools(noopClient),
          { onReveal: () => undefined },
        )
        .filter((tool) => !tool.hidden),
    createStableOrchestratorTools: () =>
      orchStable.createStableOrchestratorTools(
        orchestrator.createOrchestratorToolsForwarderTools(noopClient),
      ),
    createCodememTools: () => codemem.createCodememForwarderTools(noopClient),
    createComputerUseTools: () => desktop.createDesktopMcpTools(noopClient),
    getBrowserRevealed: (id) => {
      const store = getBrowserToolRevealStore();
      const surface = store.getSurface(id);
      return surface && !surface.revealRestoreFailed ? store.getRevealed(id) : null;
    },
  };
}

function resolveOrchestratorAttributionMode(
  value: OrchestratorAttributionMode,
): 'eager' | 'deferred' | 'stable' | 'off' {
  if (value === true) return 'eager';
  if (value === false || value === 'off') return 'off';
  return value;
}

/** Tokens a tool table costs the client, per the estimator's JSON ratio. */
function estimateToolSchemaTokens(tools: readonly McpServerToolDefinition[]): number {
  return tools.reduce(
    (total, tool) =>
      total
      + estimateTokens(
        JSON.stringify({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        }),
        { contentKind: 'json' },
      ),
    0,
  );
}

function estimateMessageTokens(message: OutputMessage): number {
  let tokens = estimateTokens(message.content);
  for (const thinking of message.thinking ?? []) {
    tokens += estimateTokens(thinking.content);
  }
  return tokens;
}

function estimateAttachmentTokens(message: OutputMessage): number {
  let tokens = 0;
  for (const attachment of message.attachments ?? []) {
    if (attachment.type.startsWith('image/')) {
      tokens += estimateTokens('', { imageCount: 1 });
    } else {
      // Non-image attachments reach the provider as text; the data URL is
      // base64 (~4/3 inflation), so estimate on the decoded size.
      tokens += estimateTokens('x'.repeat(Math.ceil(attachment.data.length * 0.75)));
    }
  }
  return tokens;
}

function sortedDetail(entries: ContextAttributionDetail[]): ContextAttributionDetail[] {
  return [...entries]
    .filter((entry) => entry.tokens > 0 || entry.measurement)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, Math.max(DETAIL_LIMIT, entries.filter(entry => entry.measurement).length));
}

export async function computeContextAttribution(
  input: ContextAttributionInput,
  deps: ContextAttributionDeps = defaultDeps(),
): Promise<ContextAttributionReport> {
  const { instance, mcpProfile } = input;

  // --- Instruction files -------------------------------------------------
  const instructionDetail: ContextAttributionDetail[] = [];
  let instructionTokens = 0;
  let instructionUnknown = false;
  try {
    const stack = await deps.resolveInstructionStack({
      workingDirectory: instance.workingDirectory,
    });
    const owned = nativeOwnedInstructionPaths({
      provider: instance.provider,
      sources: stack.sources.map((source) => ({
        path: source.path,
        kind: source.kind ?? 'custom',
        scope: source.scope ?? 'custom',
        loaded: source.loaded,
        applied: source.applied,
      })),
      readFile: (filePath) => {
        try {
          return readFileSync(filePath, 'utf8');
        } catch {
          return null;
        }
      },
      homeDir: homedir(),
      workingDirectory: instance.workingDirectory,
      remote: instance.executionLocation?.type === 'remote',
    });
    for (const source of stack.sources) {
      if (!source.loaded || !source.applied) continue;
      if (owned.has(path.normalize(path.resolve(source.path)))) continue;
      try {
        const content = await deps.readFile(source.path);
        const tokens = estimateTokens(content);
        instructionTokens += tokens;
        instructionDetail.push({ label: source.path, tokens });
      } catch {
        instructionUnknown = true;
        instructionDetail.push({ label: source.path, tokens: 0, measurement: 'unverified' });
      }
    }
  } catch (error) {
    instructionUnknown = true;
    logger.warn('Instruction stack resolution failed for attribution', {
      instanceId: instance.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  // --- MCP tool schemas ----------------------------------------------------
  const mcpDetail: ContextAttributionDetail[] = [];
  let mcpTokens = 0;
  let mcpUnknown = false;
  const onDemand: NonNullable<ContextAttributionBucket['onDemand']> = [];
  const addServer = (label: string, create: () => McpServerToolDefinition[]): void => {
    try {
      const tokens = estimateToolSchemaTokens(create());
      mcpTokens += tokens;
      mcpDetail.push({ label, tokens });
    } catch (error) {
      mcpUnknown = true;
      mcpDetail.push({ label, tokens: 0, measurement: 'unverified' });
      logger.warn('MCP schema measurement failed for attribution', {
        instanceId: instance.id,
        server: label,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  if (mcpProfile.browserGateway === 'eager') {
    addServer('browser-gateway', deps.createBrowserTools);
  } else if (mcpProfile.browserGateway === 'deferred') {
    addServer('browser-gateway (deferred)', deps.createDeferredBrowserTools);
  }
  if (mcpProfile.browserGateway === 'stable') {
    addServer('browser-gateway (stable)', deps.createStableBrowserTools);
  }
  if (mcpProfile.browserGateway === 'stable' || mcpProfile.browserGateway === 'deferred') {
    const revealed = mcpProfile.browserGateway === 'stable' ? [] : deps.getBrowserRevealed(instance.id);
    onDemand.push({ label: 'Additional browser tools', availability: revealed === null ? 'unverified' : 'not-loaded' });
    if (revealed === null) mcpUnknown = true;
    else if (revealed.length > 0) addServer('browser-gateway (revealed)', () => deps.createBrowserTools().filter(tool => revealed.includes(tool.name)));
  }
  const orchestratorMode = resolveOrchestratorAttributionMode(mcpProfile.orchestratorTools);
  if (orchestratorMode === 'eager') addServer('orchestrator-tools', deps.createOrchestratorTools);
  else if (orchestratorMode === 'deferred') {
    addServer('orchestrator-tools (deferred)', deps.createDeferredOrchestratorTools);
  } else if (orchestratorMode === 'stable') {
    addServer('orchestrator-tools (stable)', deps.createStableOrchestratorTools);
  }
  if (orchestratorMode === 'stable' || orchestratorMode === 'deferred') {
    onDemand.push({ label: 'Additional Harness tools', availability: orchestratorMode === 'stable' ? 'not-loaded' : 'unverified' });
    if (orchestratorMode === 'deferred') mcpUnknown = true;
  }
  if (mcpProfile.codemem) addServer('codemem', deps.createCodememTools);
  // LT-040: must match the registered server name, or this attribution row is
  // labelled with a name no provider config actually uses.
  if (mcpProfile.computerUse) addServer(COMPUTER_USE_MCP_SERVER_NAME, deps.createComputerUseTools);

  // --- Conversation, tool results, attachments -----------------------------
  let conversationTokens = 0;
  let toolTokens = 0;
  let attachmentTokens = 0;
  for (const message of instance.outputBuffer) {
    attachmentTokens += estimateAttachmentTokens(message);
    if (message.type === 'tool_use' || message.type === 'tool_result') {
      toolTokens += estimateMessageTokens(message);
    } else if (message.type === 'assistant' || message.type === 'user' || message.type === 'system') {
      conversationTokens += estimateMessageTokens(message);
    }
  }

  const buckets: ContextAttributionBucket[] = [
    { key: 'instructionFiles', tokens: instructionTokens, detail: sortedDetail(instructionDetail),
      ...(instructionUnknown ? { measurement: instructionTokens > 0 ? 'partial' as const : 'unverified' as const } : {}) },
    { key: 'mcpToolSchemas', tokens: mcpTokens, detail: sortedDetail(mcpDetail), onDemand,
      ...(mcpUnknown ? { measurement: mcpTokens > 0 ? 'partial' as const : 'unverified' as const } : {}) },
    { key: 'conversationHistory', tokens: conversationTokens },
    { key: 'toolResults', tokens: toolTokens },
    { key: 'attachments', tokens: attachmentTokens },
  ];

  const aggregateUsed = instance.contextUsage?.used;
  const report: ContextAttributionReport = {
    instanceId: instance.id,
    computedAt: Date.now(),
    buckets,
  };
  if (typeof aggregateUsed === 'number' && aggregateUsed > 0) {
    const known = buckets.reduce((total, bucket) => total + bucket.tokens, 0);
    buckets.push({ key: 'other', tokens: Math.max(0, aggregateUsed - known) });
    report.aggregateUsed = aggregateUsed;
    report.aggregateTotal = instance.contextUsage.total;
    report.aggregateIsEstimated = instance.contextUsage.isEstimated === true;
  }
  return report;
}
