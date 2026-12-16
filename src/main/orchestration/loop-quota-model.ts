/**
 * The Claude model a loop's next round runs, or the models it may run on, for the
 * quota throttle (LT-1244, LT-1361).
 *
 * Claude reports some weekly windows per model (`claude.weekly-fable`, …). The
 * throttle counts such a window only for a loop on that model, so it must know
 * which model the round will use. That follows the iteration's adapter choice
 * (`decideAdapterBorrow`): an unpinned same-session loop runs on the chat's live
 * Claude session and its model; otherwise the loop's own model resolves as the
 * iteration's does. A configured downshift is ignored, so a downshift holds while
 * the configured model's window stays full. Null (unknown) keeps every window.
 *
 * Under the `auto` loop routing policy each round's model is picked from that
 * round's assembled prompt, which does not exist yet when the throttle runs, so
 * the answer is the set of models the router may pick: a window counts when it
 * limits any of them (LT-1361). Guessing one from the loop's first prompt let a
 * round start on a model whose own week was spent; counting every window would
 * park on a model the router never picks (LT-1244).
 */

import type { LoopState } from '../../shared/types/loop.types';
import { promptRoutedLoopModels, resolveModelForInvocation } from './invocation-model-resolver';
import type { QuotaModel } from './loop-quota-throttle';
import { hasPinnedLoopExecution, loopRoundModel } from './loop-execution-authority';

/** The model of the chat's live Claude session, or null when it has none. */
export type LoopChatModelReader = (chatId: string) => string | null;

let liveChatModel: LoopChatModelReader = () => null;

/** Production wiring (default invokers) reads the instance manager; tests pass a stub. */
export function setLoopLiveChatModelReader(reader: LoopChatModelReader): void {
  liveChatModel = reader;
}

export function _resetLoopQuotaModelForTesting(): void {
  liveChatModel = () => null;
}

export function resolveLoopQuotaModel(state: LoopState): QuotaModel {
  const config = state.config;
  if (config.provider !== 'claude') return null;
  try {
    const borrowsChat = !hasPinnedLoopExecution(config)
      && (config.contextStrategy ?? 'same-session') === 'same-session'
      && !(config.executionCwd && config.executionCwd !== config.workspaceCwd);
    const chatModel = borrowsChat ? liveChatModel(state.chatId) : null;
    if (chatModel && chatModel !== 'default') return chatModel;
    const payloadModel = loopRoundModel(config);
    const routedModels = promptRoutedLoopModels(payloadModel);
    if (routedModels) return routedModels;
    return resolveModelForInvocation({
      cliType: 'claude',
      requestedProvider: 'claude',
      payloadModel,
      // Past the check above the prompt can only move a round down to the fast
      // model (the cheap-model check), which no window Claude reports today limits
      // on its own.
      prompt: '',
      routingIntent: 'loop',
      routingPolicyKey: 'loop',
    })?.trim() || null;
  } catch {
    return null;
  }
}
