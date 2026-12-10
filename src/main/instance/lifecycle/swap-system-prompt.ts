/**
 * The system prompt for a restart of an existing session: a model, provider or
 * Auto-approve change (runtime-reconciler.ts) and an agent-mode change
 * (agent-mode-change.ts). Both restarted the CLI with only the agent's own text,
 * leaving out the instruction files, the guide, the permission note, the helper
 * rule and the memory blocks a freshly created session is given. This builds it
 * with the same assembler `createInstance` uses.
 *
 * `resumed` says whether the CLI picks up its old provider session. A resumed
 * session already had the project brief, lessons and map, so it is treated as a
 * continuation (the assembler's own rule for a restored session: those three are
 * left out and the wake block is shown without counting a new showing). A new
 * provider session, including the fresh fallback after a failed resume, gets all
 * of them.
 */

import type { AgentProfile } from '../../../shared/types/agent.types';
import type { Instance } from '../../../shared/types/instance.types';
import type { UnifiedSpawnOptions } from '../../cli/adapters/adapter-factory';
import type { CliType } from '../../cli/cli-detection';
import { assembleInstanceSystemPrompt, type AssembleInstanceSystemPromptDeps } from '../instance-system-prompt';

export interface SwapSystemPromptDeps extends AssembleInstanceSystemPromptDeps {
  /** The instruction-file hierarchy for a working directory, as `createInstance` loads it. */
  loadPromptHierarchy(workDir: string, provider: string, options: { remote: boolean }): Promise<string[]>;
}

export type SwapSystemPrompt = Pick<UnifiedSpawnOptions, 'systemPrompt' | 'systemPromptAfterFirstTurn'>;

/** Bound to the lifecycle's dependencies once; the reconciler and the agent-mode change call it per restart. */
export type SwapSystemPromptBuilder = (
  instance: Instance,
  agent: AgentProfile,
  cliType: CliType,
  resumed: boolean,
) => Promise<SwapSystemPrompt>;

/**
 * Both keys are always returned, so spreading the result over earlier spawn
 * options replaces both (a fresh fallback must not keep the resumed prompt's
 * `systemPromptAfterFirstTurn`).
 */
export async function buildSwapSystemPrompt(
  deps: SwapSystemPromptDeps,
  instance: Instance,
  agent: AgentProfile,
  cliType: CliType,
  resumed: boolean,
): Promise<SwapSystemPrompt> {
  const target = instance.modelRuntimeTarget;
  // As `createInstance`: a local model is prompted for the endpoint it runs on.
  const promptProvider = target?.kind === 'local-model' ? target.endpointProvider : cliType;
  const instructionPrompts = instance.depth === 0
    ? await deps.loadPromptHierarchy(instance.workingDirectory, promptProvider, { remote: instance.executionLocation.type === 'remote' })
    : [];
  const { systemPrompt, systemPromptAfterFirstTurn } = await assembleInstanceSystemPrompt({
    instance,
    // The metadata and parent decide a member's, a scheduled job's and a queue worker's lean start, as at creation.
    config: {
      workingDirectory: instance.workingDirectory,
      provider: instance.provider,
      parentId: instance.parentId,
      metadata: instance.metadata,
      resume: resumed,
    },
    resolvedProvider: promptProvider,
    resolvedAgent: agent,
    instructionPrompts,
    initialUserMessageContent: undefined,
    deps,
  });
  return { systemPrompt, systemPromptAfterFirstTurn };
}
