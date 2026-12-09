/**
 * Instance system-prompt assembly (extracted from instance-lifecycle.ts to
 * keep it under the LOC ratchet ceiling).
 *
 * Builds a fresh instance's system prompt via the locked injection contract
 * (WS-B4): every block is registered through `composer` in
 * `SYSTEM_PROMPT_BLOCK_ORDER` so the assembled prompt stays byte-stable for
 * identical inputs (prompt-cache prefix reuse). See prompt-injection-contract.ts
 * for the contract itself.
 *
 * Also builds the initial-turn runtime context block (indexed codebase
 * context for the first message) and kicks off project-knowledge mining —
 * neither is one of the nine system-prompt blocks, but both are computed
 * inline here to preserve the exact interleaved execution order the
 * pre-extraction code ran in (between the wake-context and mcp-tool-context
 * blocks).
 *
 * Extraction contract: `assembleInstanceSystemPrompt`'s composed prompt and
 * manifest-log shape must stay byte-identical to the pre-extraction code —
 * see instance-lifecycle-system-prompt-contract.spec.ts, which exercises the
 * real InstanceLifecycleManager.createInstance() path.
 */

import type { AgentProfile } from '../../shared/types/agent.types';
import { memberProfileIdOf } from '../../shared/utils/mobile-profile-stamp';
import { machineSessionReasonOf } from '../../shared/utils/machine-session';
import type { Instance, InstanceCreateConfig } from '../../shared/types/instance.types';
import { estimateTokens as sharedEstimateTokens } from '../../shared/utils/token-estimate';
import type { McpRuntimeToolContextSelection } from '../mcp/mcp-runtime-tool-context';
import { getMcpManager } from '../mcp/mcp-manager';
import { getContextWorkerClient } from './context-worker-client';
import { prepareRetrievalQuery } from '../memory/retrieval-eval/retrieval-query';
import { getProjectMemoryBriefService } from '../memory/project-memory-brief';
import { extractAuthoredLessons } from '../memory/project-story-convention';
import { getProjectKnowledgeCoordinator } from '../memory/project-knowledge-coordinator';
import { getIndexedCodebaseContextService } from '../indexing/indexed-codebase-context';
import { getSettingsManager } from '../core/config/settings-manager';
import { getLogger } from '../logging/logger';
import { getHarnessGuidance, HARNESS_GUIDE, shouldReceiveHarnessGuide } from '../orchestration/harness-guidance';
import { callWithDeadline } from '../util/deadline';
import {
  applyOutputStyle,
  isOutputStyleInjectableProvider,
  isOutputStyleName,
} from './output-style';
import { getOutputStyleRegistry } from './output-style-registry';
import { buildToolPermissionPrompt } from './lifecycle/tool-permission-prompt';
import { CLAUDE_HELPER_REVIEWER_RULE } from '../cli/adapters/claude-subagent-policy';
import { isRestoreOrReplayContinuity } from './lifecycle/create-validation-helpers';
import type {
  SystemPromptBlockKind,
  SystemPromptBlockManifestEntry,
} from '../context/prompt-injection-contract';
import { advisoryCharBudget, createBudgetedSystemPromptComposer } from '../context/budgeted-system-prompt';
import { recordRepoMapArm } from '../core/system/session-policy-log';
import { REPO_MAP_TRIAL_ENDS_AT, repoMapArmFor, repoMapTrialActive } from '../memory/repo-map-trial';
import {
  buildContextManifestEntries,
  recordContextManifest,
} from '../context/context-manifest-store';
import type { LifecycleDependencies } from './instance-lifecycle.types';
import type { InitialPromptGuidance } from './lifecycle/initial-prompt-recovery';

const logger = getLogger('InstanceSystemPrompt');

/**
 * How long create-time prompt enrichers (observation memory, MCP tool
 * context) may run before we assemble the system prompt without them. A
 * genuinely-async enricher that exceeds this is not waited on; its result,
 * if it eventually arrives, is deferred into the next turn as a continuity
 * preamble rather than blocking the first send. (Synchronous enrichers
 * can't be interrupted by a deadline — those need an off-thread move,
 * tracked separately.)
 */
const CREATE_ENRICHER_DEADLINE_MS = 600;

/** The subset of `LifecycleDependencies` this assembly needs, plus a callback for deferred enrichers. */
export interface AssembleInstanceSystemPromptDeps {
  buildObservationContext: LifecycleDependencies['buildObservationContext'];
  buildWakeContextText: LifecycleDependencies['buildWakeContextText'];
  buildMcpRuntimeToolContextSelection: LifecycleDependencies['buildMcpRuntimeToolContextSelection'];
  /** Queues a create-time enricher that missed its deadline into the next turn's continuity preamble. */
  deferEnricherPreamble: (instanceId: string, label: string, text: string | null) => void;
}

export interface AssembleInstanceSystemPromptParams {
  instance: Instance;
  config: InstanceCreateConfig;
  resolvedAgent: AgentProfile;
  /** Merged INSTRUCTIONS.md / CLAUDE.md hierarchy (empty for child instances). */
  instructionPrompts: readonly string[];
  /** The initial user message content, if any — feeds the indexed codebase context lookup. */
  initialUserMessageContent: string | undefined;
  deps: AssembleInstanceSystemPromptDeps;
  /**
   * The provider the session will actually run on. `config.provider` can be
   * undefined or 'auto' (it defaults to the user's default CLI), so callers
   * that have resolved it pass it here; otherwise `config.provider` is used.
   */
  resolvedProvider?: string;
}

export interface AssembleInstanceSystemPromptResult {
  systemPrompt: string;
  systemPromptAfterFirstTurn?: string;
  systemPromptManifest: SystemPromptBlockManifestEntry[];
  /** Hidden runtime-only context to prepend to the initial prompt sent to the provider. */
  initialRuntimeContextBlock: string | undefined;
  initialPromptGuidance?: InitialPromptGuidance;
}

/**
 * Build a fresh instance's initial-turn runtime context block (indexed
 * codebase context for the first message). Not one of the nine system-prompt
 * blocks — kept here (rather than back in instance-lifecycle.ts) purely to
 * preserve its original execution position relative to the wake-context and
 * mcp-tool-context blocks.
 */
async function buildInitialRuntimeContextBlock(
  instance: Instance,
  config: InstanceCreateConfig,
  initialPrompt: string | undefined,
): Promise<Pick<AssembleInstanceSystemPromptResult, 'initialRuntimeContextBlock' | 'initialPromptGuidance'>> {
  const blocks = [config.initialContextBlock?.trim()].filter(Boolean) as string[];
  const prompt = initialPrompt?.trim();
  if (!prompt || instance.depth !== 0 || isRestoreOrReplayContinuity(config)) {
    return { initialRuntimeContextBlock: blocks.length > 0 ? blocks.join('\n\n') : undefined };
  }

  try {
    const service = getIndexedCodebaseContextService();
    const indexedContext = await service.buildContext({
      workspacePath: instance.workingDirectory,
      query: prompt,
      maxTokens: 900,
      topK: 5,
      storeLookupDeadlineMs: CREATE_ENRICHER_DEADLINE_MS,
    });
    const indexedBlock = service.formatContextBlock(indexedContext);
    if (indexedBlock) {
      blocks.push(indexedBlock);
      logger.info('Injected indexed codebase context into initial prompt', {
        instanceId: instance.id,
        storeId: indexedContext?.storeId,
        resultCount: indexedContext?.results.length ?? 0,
        tokens: indexedContext?.tokens ?? 0,
      });
    }
  } catch (error) {
    logger.warn('Failed to build indexed codebase context for initial prompt', {
      instanceId: instance.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  let initialPromptGuidance: InitialPromptGuidance | undefined;
  if (config.initialUserMessageSource === 'current-submission'
    && shouldReceiveHarnessGuide(instance, config)) {
    const guidance = getHarnessGuidance().takeHarnessGuidance(instance, prompt, 'first-message');
    initialPromptGuidance = { ...guidance, contextBlockBeforeGuidance: blocks.join('\n\n') || undefined };
    if (guidance.text) blocks.push(guidance.text);
  }

  return { initialRuntimeContextBlock: blocks.length > 0 ? blocks.join('\n\n') : undefined, initialPromptGuidance };
}

/**
 * Assemble a fresh instance's system prompt via the locked injection
 * contract (WS-B4): every block is registered through `composer` in
 * `SYSTEM_PROMPT_BLOCK_ORDER` so the assembled prompt stays byte-stable for
 * identical inputs (prompt-cache prefix reuse). See prompt-injection-contract.ts.
 */
export async function assembleInstanceSystemPrompt(
  params: AssembleInstanceSystemPromptParams,
): Promise<AssembleInstanceSystemPromptResult> {
  const { instance, config, resolvedProvider, resolvedAgent, instructionPrompts, initialUserMessageContent, deps } = params;
  const settings = getSettingsManager();
  // A phone-app member's session never carries the owner's instructions, memory or connectors.
  const memberSession = memberProfileIdOf(config.metadata) !== undefined;
  // A scheduled job gets the project brief only: no lessons, repository map or wake context.
  const scheduledJob = machineSessionReasonOf(config) === 'automation';

  const promptProvider = resolvedProvider ?? config.provider;
  const systemPromptComposer = createBudgetedSystemPromptComposer(promptProvider, instance.id);
  // WS-C6: kinds where a real fetch/build failure or deadline timeout was
  // observed (as opposed to "genuinely no content this time") — see
  // context-manifest-store.ts's 'unavailable' status.
  const unavailableBlockKinds = new Set<SystemPromptBlockKind>();

  let instructionsBlockContent = resolvedAgent.systemPrompt || '';
  if (instructionPrompts.length > 0 && !memberSession) {
    // Only remove byte-identical copies supplied to this assembly. A file's
    // presence on disk is not evidence that the native provider loaded it.
    const instructionSection = [...new Set(instructionPrompts)].join('\n\n---\n\n');
    instructionsBlockContent = `${instructionSection}\n\n---\n\n${instructionsBlockContent}`;
    logger.info('Prepended instruction prompts to system prompt', { count: instructionPrompts.length });
  }

  // Output style (claude2_todo #29): append the selected communication-style
  // directive for root sessions on system-prompt-injectable providers.
  // Default 'default' is a no-op, so this is inert unless the user opts in.
  // A 'replace'-mode user style (full-prompt-swap) folds into the
  // instructions block itself rather than the output-style block, since
  // it discards the base prompt entirely — matching
  // applyResolvedOutputStyle's original behaviour.
  let outputStyleBlockContent = '';
  if (instance.depth === 0) {
    const outputStyle = settings.getAll().outputStyle;
    if (outputStyle && outputStyle !== 'default' && isOutputStyleInjectableProvider(config.provider)) {
      if (isOutputStyleName(outputStyle)) {
        // Built-in style (unchanged behaviour — append-only).
        const directive = applyOutputStyle('', outputStyle);
        if (directive) {
          outputStyleBlockContent = directive;
          logger.info('Applied output style to system prompt', { outputStyle });
        }
      } else {
        // User-authored `.md` style: append or full-prompt-swap (mode: replace).
        const userStyle = await getOutputStyleRegistry()
          .resolveUserStyle(instance.workingDirectory, outputStyle)
          .catch((err) => {
            logger.warn('User output-style resolution failed', { outputStyle, error: String(err) });
            return null;
          });
        if (userStyle && userStyle.directive) {
          if (userStyle.mode === 'replace') {
            instructionsBlockContent = userStyle.directive;
          } else {
            outputStyleBlockContent = userStyle.directive;
          }
          logger.info('Applied output style to system prompt', { outputStyle });
        }
      }
    }
  }

  systemPromptComposer.add('instructions', instructionsBlockContent);
  systemPromptComposer.add('output-style', outputStyleBlockContent);

  // Inject observation memory context (learned reflections from past sessions).
  // Deadline-bounded and off-thread via the context worker.
  const observationQuery = config.initialPrompt
    ? prepareRetrievalQuery(config.initialPrompt).query
    : '';
  if (observationQuery && !memberSession) {
    try {
      const observationContext = await callWithDeadline(
        deps.buildObservationContext(observationQuery, instance.id),
        {
          ms: CREATE_ENRICHER_DEADLINE_MS,
          fallback: '',
          onTimeout: () => {
            unavailableBlockKinds.add('observation-memory');
            logger.info('Observation context exceeded create deadline; deferring to next turn', {
              instanceId: instance.id,
            });
          },
          onError: (err) => {
            unavailableBlockKinds.add('observation-memory');
            logger.warn('Failed to inject observation context', {
              error: err instanceof Error ? err.message : String(err),
            });
          },
          onLateResult: (text) => deps.deferEnricherPreamble(instance.id, 'observation', text),
        },
      );
      systemPromptComposer.add('observation-memory', observationContext);
      if (observationContext) {
        logger.info('Injected observation memory context into system prompt', {
          noteCount: observationContext.match(/^- \*\*/gm)?.length ?? 0,
        });
      }
    } catch (err) {
      unavailableBlockKinds.add('observation-memory');
      logger.warn('Failed to inject observation context', { error: err instanceof Error ? err.message : String(err) });
    }
  }

  // Inject a compact, project-scoped memory brief for fresh root sessions.
  if (instance.depth === 0 && !memberSession && !isRestoreOrReplayContinuity(config)) {
    try {
      const projectBriefRequest = {
        projectPath: instance.workingDirectory,
        instanceId: instance.id,
        initialPrompt: prepareRetrievalQuery(config.initialPrompt ?? '').query,
        provider: config.provider,
        model: config.modelOverride || resolvedAgent.modelOverride || settings.getAll().defaultModel,
      };
      let projectBrief = await getContextWorkerClient()
        .buildProjectMemoryBrief(projectBriefRequest)
        .catch((error) => {
          logger.warn('Context worker failed to build project memory brief; falling back to main process', {
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        });
      projectBrief ??= await getProjectMemoryBriefService().buildBrief(projectBriefRequest);
      if (projectBrief.text.trim()) {
        systemPromptComposer.add('project-brief', projectBrief.text);
        logger.info('Injected project memory brief into system prompt', {
          projectKey: projectBrief.stats.projectKey,
          candidatesScanned: projectBrief.stats.candidatesScanned,
          candidatesIncluded: projectBrief.stats.candidatesIncluded,
          sourceCounts: projectBrief.sources.reduce<Record<string, number>>((counts, source) => {
            counts[source.type] = (counts[source.type] ?? 0) + 1;
            return counts;
          }, {}),
          truncated: projectBrief.stats.truncated,
        });
      }
    } catch (err) {
      unavailableBlockKinds.add('project-brief');
      logger.warn('Failed to inject project memory brief', {
        error: err instanceof Error ? err.message : String(err),
        instanceId: instance.id,
      });
    }
  }

  // A7#15: inject authored project lessons (.aio/lessons.md) into fresh
  // root sessions. The file is git-trackable and written by humans/agents;
  // injecting it carries hard-won knowledge into the next session. Skipped
  // when the file holds only its skeleton placeholder (no real entries).
  if (instance.depth === 0 && !memberSession && !scheduledJob && !isRestoreOrReplayContinuity(config)) {
    try {
      const lessons = extractAuthoredLessons({ projectRoot: instance.workingDirectory });
      if (lessons) {
        systemPromptComposer.add('lessons', lessons);
        logger.info('Injected project lessons into system prompt', {
          instanceId: instance.id,
          chars: lessons.length,
        });
      }
    } catch (err) {
      unavailableBlockKinds.add('lessons');
      logger.warn('Failed to inject project lessons', {
        error: err instanceof Error ? err.message : String(err),
        instanceId: instance.id,
      });
    }
  }

  // E14: inject a compact ranked repo map for fresh root sessions so the
  // agent has structural project context without reading every file.
  if (instance.depth === 0 && !memberSession && !scheduledJob && !isRestoreOrReplayContinuity(config)
      && instance.workingDirectory && settings.getAll().injectRepoMap) {
    try {
      const { getRepoMapService } = await import('../memory/repo-map-service');
      // Built at the size the composer keeps for this provider, so it is not cut again; the setting is an upper bound.
      const repoMap = await getRepoMapService().buildRepoMap({
        projectPath: instance.workingDirectory,
        tokenBudget: Math.min(
          settings.getAll().repoMapTokenBudget,
          Math.floor((advisoryCharBudget('repo-map', promptProvider) ?? Infinity) / 4),
        ),
      });
      // While the on/off trial runs, half of the sessions are built the map but not given it.
      const arm = repoMapArmFor(instance.id);
      const trialActive = repoMap.text.trim() !== '' && repoMapTrialActive();
      if (trialActive) {
        recordRepoMapArm({
          event: 'repo-map-arm', instanceId: instance.id, sessionId: instance.sessionId, provider: promptProvider,
          arm, paths: repoMap.paths, trialEndsAt: REPO_MAP_TRIAL_ENDS_AT,
        });
      }
      if (repoMap.text.trim() && (!trialActive || arm === 'on')) {
        systemPromptComposer.add('repo-map', repoMap.text);
        logger.info('Injected repo map into system prompt', {
          instanceId: instance.id,
          filesIncluded: repoMap.stats.filesIncluded,
          filesConsidered: repoMap.stats.filesConsidered,
          tokensUsed: repoMap.stats.tokensUsed,
          truncated: repoMap.stats.truncated,
          fallback: repoMap.stats.fallback,
        });
      }
    } catch (err) {
      unavailableBlockKinds.add('repo-map');
      logger.warn('Failed to inject repo map', {
        error: err instanceof Error ? err.message : String(err),
        instanceId: instance.id,
      });
    }
  }

  // Inject wake-up context (mempalace L0 identity + L1 essential story)
  if (instance.depth === 0 && !memberSession && !scheduledJob) {
    try {
      const wakeText = await callWithDeadline(
        () => deps.buildWakeContextText(instance.workingDirectory,
          !config.isRestoredSession && !isRestoreOrReplayContinuity(config)),
        {
          ms: CREATE_ENRICHER_DEADLINE_MS,
          fallback: null,
          onTimeout: () => {
            unavailableBlockKinds.add('wake-context');
            logger.info('Wake context exceeded create deadline; continuing without it', {
              instanceId: instance.id,
            });
          },
          onError: (error) => {
            unavailableBlockKinds.add('wake-context');
            logger.warn('Failed to build wake context off-thread', {
              instanceId: instance.id,
              error: error instanceof Error ? error.message : String(error),
            });
          },
        },
      );
      if (wakeText && wakeText.trim().length > 30) {
        systemPromptComposer.add('wake-context', wakeText);
        logger.info('Injected wake-up context into system prompt', {
          tokenEstimate: sharedEstimateTokens(wakeText),
        });
      }
    } catch (err) {
      unavailableBlockKinds.add('wake-context');
      logger.warn('Failed to inject wake context', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Register and refresh project knowledge for the working directory (async, fire-and-forget).
  if (instance.depth === 0 && !memberSession && instance.workingDirectory) {
    getProjectKnowledgeCoordinator().ensureProjectKnown(
      instance.workingDirectory,
      'instance-working-directory',
      { autoRefresh: true },
    ).catch((err) => {
      logger.warn('Codebase mining failed', {
        error: err instanceof Error ? err.message : String(err),
        workingDirectory: instance.workingDirectory,
      });
    });
  }

  const initialRuntimeContext = await buildInitialRuntimeContextBlock(
    instance,
    config,
    memberSession ? undefined : initialUserMessageContent,
  );

  // MCP runtime tool selection. Deadline-bounded: a slow tool-load (or a
  // large connector set) defers into the next turn rather than holding up
  // the first send.
  // Only adds a block when a server saved under Settings, MCP is connected; none connected means nothing is added.
  try {
    const mcpManager = getMcpManager();
    const runtimeToolSelection = await callWithDeadline<
      McpRuntimeToolContextSelection | null
    >(
      () => memberSession
        ? Promise.resolve(null)
        : deps.buildMcpRuntimeToolContextSelection(
          mcpManager.exportRuntimeToolContextSnapshot(),
          config.initialPrompt,
          6,
        ),
      {
        ms: CREATE_ENRICHER_DEADLINE_MS,
        fallback: null,
        onTimeout: () => {
          unavailableBlockKinds.add('mcp-tool-context');
          logger.info('MCP tool context exceeded create deadline; deferring to next turn', {
            instanceId: instance.id,
          });
        },
        onLateResult: (selection) => {
          if (!selection) {
            return;
          }
          void mcpManager
            .hydrateRuntimeToolContextSelection(selection)
            .then((ctx) => {
              deps.deferEnricherPreamble(
                instance.id,
                'mcp',
                mcpManager.formatRuntimeToolContext(ctx),
              );
            })
            .catch((error) => {
              logger.warn('Failed to hydrate deferred MCP tool context', {
                instanceId: instance.id,
                error: error instanceof Error ? error.message : String(error),
              });
            });
        },
      },
    );
    const runtimeToolContext = runtimeToolSelection
      ? await mcpManager.hydrateRuntimeToolContextSelection(runtimeToolSelection)
      : null;
    const mcpPrompt = runtimeToolContext
      ? mcpManager.formatRuntimeToolContext(runtimeToolContext)
      : null;
    if (runtimeToolContext && mcpPrompt) {
      systemPromptComposer.add('mcp-tool-context', mcpPrompt);
      logger.info('Injected deferred MCP runtime tool context into system prompt', {
        selectedTools: runtimeToolContext.selectedTools.length,
        deferredToolCount: runtimeToolContext.deferredToolCount,
        serverCount: runtimeToolContext.serverSummaries.length,
      });
    }
  } catch (err) {
    unavailableBlockKinds.add('mcp-tool-context');
    logger.warn('Failed to inject MCP runtime tool context', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  systemPromptComposer.add('tool-permissions', buildToolPermissionPrompt(instance.yoloMode));

  // A18: the reviewer rule for Claude sessions (fixed text, governing, so not
  // in ADVISORY_CHAR_BUDGETS; one cache write per session). It reaches chats,
  // children, plan-queue workers and scheduled jobs alike. Other providers add
  // an empty block so the contract order stays enforced.
  const helperRulesProvider = params.resolvedProvider ?? config.provider;
  systemPromptComposer.add(
    'claude-helper-rules',
    helperRulesProvider === 'claude' ? CLAUDE_HELPER_REVIEWER_RULE : '',
  );
  systemPromptComposer.add('harness-guide', !memberSession && shouldReceiveHarnessGuide(instance, config) ? HARNESS_GUIDE : '');

  const { text: systemPrompt, manifest: systemPromptManifest, textAfterFirstTurn: systemPromptAfterFirstTurn } = systemPromptComposer.compose();
  logger.debug('Composed system prompt manifest', {
    instanceId: instance.id,
    blocks: systemPromptManifest,
  });

  // WS-C6: record this assembly as a new epoch in the per-instance context
  // manifest history. `createInstance()` is the sole caller of this function
  // (see the module header's extraction contract), and it is itself the
  // entry point for every flow that produces a *new* Instance object —
  // first-time spawn, fork, history import, and continuity revival/restore
  // all funnel through it. A restore/revival/fork is a 'respawn' of prior
  // context under a new instance id; a genuinely first-time session is a
  // 'spawn'. (The separate 'restart-compact' trigger covers restartFreshInstance,
  // which reuses the same instance id and does not call this function at
  // all — see its own recordContextManifest call in instance-lifecycle.ts.)
  const manifestTrigger =
    config.isRestoredSession === true || isRestoreOrReplayContinuity(config) ? 'respawn' : 'spawn';
  recordContextManifest(
    instance.id,
    manifestTrigger,
    buildContextManifestEntries(systemPromptManifest, unavailableBlockKinds),
    { note: systemPromptComposer.budgetNote() },
  );

  return { systemPrompt, systemPromptAfterFirstTurn, systemPromptManifest, ...initialRuntimeContext };
}
