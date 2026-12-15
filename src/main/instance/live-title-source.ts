/**
 * Ask a resident Claude process for a title; Harness owns persistence. A Claude
 * session asks its own process. A session on another CLI (Codex, OpenCode,
 * Antigravity) has no title channel, so it borrows any running local Claude
 * session's: the request is a side call that the lending session neither saves
 * nor shows. A provider whose text must stay with it (Copilot) names its own
 * sessions instead.
 */
import type { ClaudeControlReply } from '../cli/adapters/claude-control-channel';
import { recordModelCall } from '../core/system/model-call-recorder';
import { isAdapterOnLoan, isRuntimeChangeInFlight } from './lifecycle/adapter-loan-registry';

interface ControlCapableAdapter {
  requestControl?: (subtype: string, fields: Record<string, unknown>, timeoutMs: number) => Promise<ClaudeControlReply>;
  getAdapterCapabilities?: () => { residentSession?: boolean };
}

interface TitledInstance {
  provider?: string;
  status?: string;
  isRenamed?: boolean;
}

interface LendingCandidate {
  id: string;
  provider?: string;
  status?: string;
  executionLocation?: { type: string };
}

export interface LiveTitleAdapterSource {
  getAdapter(instanceId: string): unknown;
  /**
   * When provided, a Claude session that is still starting is waited for.
   * Without it only an adapter that is resident right now is asked.
   */
  getInstance?(instanceId: string): TitledInstance | undefined;
  /** When provided, a session on another CLI borrows one of these Claude sessions' title channel. */
  getAllInstances?(): readonly LendingCandidate[];
  /**
   * A provider whose sessions' text must stay with it, so it is never sent to a
   * Claude session for a name. Without it every provider may borrow.
   */
  keepsTextWithProvider?(provider: string): boolean;
  /** Names a session of a provider whose text stays with it, through that provider. Without it such a session keeps its first-message title. */
  askOwnProvider?(instanceId: string, provider: string, description: string): Promise<string | null>;
}

/**
 * `createInstance` asks for the title before the adapter is registered and
 * before its process has a live pipe, so the first look finds no resident
 * session. Check again until it is resident, for at most this long.
 */
const RESIDENT_WAIT_MS = 120_000;
const RESIDENT_POLL_MS = 500;
/** A session in one of these states will not become resident for this title. */
const SESSION_GONE = new Set(['error', 'failed', 'terminated', 'cancelled', 'superseded',
  'hibernating', 'hibernated']);

type ResidentAdapter = ControlCapableAdapter & Required<Pick<ControlCapableAdapter, 'requestControl'>>;
/** Who answers: a resident Claude adapter, or the session's own provider when its text stays with it. */
type TitleChannel = { adapter: ResidentAdapter } | { ownProvider: string };

function isResident(adapter: ControlCapableAdapter | undefined): adapter is ResidentAdapter {
  return Boolean(adapter?.requestControl && adapter.getAdapterCapabilities?.().residentSession);
}

/** A new instance carries 'auto' (or nothing) until init resolves its provider. */
function isUnresolvedProvider(provider: string | undefined): boolean {
  return !provider || provider === 'auto';
}

/** A running local Claude session, other than the one being named, that is free to answer a side call. */
function findLendingAdapter(
  source: LiveTitleAdapterSource,
  instanceId: string,
  replaced?: ResidentAdapter,
): ResidentAdapter | undefined {
  for (const candidate of source.getAllInstances?.() ?? []) {
    if (candidate.id === instanceId || candidate.provider !== 'claude') continue;
    if (SESSION_GONE.has(candidate.status ?? '') || candidate.executionLocation?.type === 'remote') continue;
    if (isAdapterOnLoan(candidate.id) || isRuntimeChangeInFlight(candidate.id)) continue;
    const adapter = source.getAdapter(candidate.id) as ControlCapableAdapter | undefined;
    if (isResident(adapter) && adapter !== replaced) return adapter;
  }
  return undefined;
}

/**
 * Resolves who to ask, waiting while a Claude session is still being created
 * (including while its provider is unresolved), or, for a session on another
 * CLI, until a Claude session is running to lend its channel. A provider whose
 * text stays with it is answered by its own provider. Returns undefined when
 * none is coming: a missing or ended instance, a rename, a provider whose text
 * stays with it and no way to ask it, or the wait ran out. `replaced` is an
 * adapter whose process already went away; only a different one is returned.
 */
async function awaitTitleChannel(
  source: LiveTitleAdapterSource,
  instanceId: string,
  deadline: number,
  replaced?: ResidentAdapter,
): Promise<TitleChannel | undefined> {
  for (;;) {
    const adapter = source.getAdapter(instanceId) as ControlCapableAdapter | undefined;
    const instance = source.getInstance?.(instanceId);
    // The user's name wins: do not spend a request on a title nobody will use.
    if (instance?.isRenamed) return undefined;
    if (isResident(adapter) && adapter !== replaced) return { adapter };
    if (!instance || SESSION_GONE.has(instance.status ?? '')) return undefined;
    // `createInstance` seeds the provider as 'auto' and writes the real one
    // later, during init; only a known non-Claude provider borrows.
    const provider = instance.provider;
    if (provider && !isUnresolvedProvider(provider) && provider !== 'claude') {
      if (source.keepsTextWithProvider?.(provider)) {
        return source.askOwnProvider ? { ownProvider: provider } : undefined;
      }
      if (!source.getAllInstances) return undefined;
      const lender = findLendingAdapter(source, instanceId, replaced);
      if (lender) return { adapter: lender };
    }
    if (Date.now() >= deadline) return undefined;
    await new Promise<void>((resolve) => { setTimeout(resolve, RESIDENT_POLL_MS).unref?.(); });
  }
}

interface AskOutcome {
  title: string | null;
  /**
   * The process went away before replying: the request never reached it, or it
   * exited mid-request. An account switch replaces the process this way, often
   * seconds after a new session starts, exactly when its title is requested.
   */
  processGone: boolean;
}

async function askForTitle(adapter: ResidentAdapter, instanceId: string, description: string): Promise<AskOutcome> {
  let title: string | null = null;
  let processGone = false;
  try {
    const reply = await adapter.requestControl('generate_session_title',
      { description, persist: false }, 30_000);
    // `not-running` means the request never reached the CLI: nothing to record.
    if (!reply.ok && reply.code === 'not-running') return { title: null, processGone: true };
    if (reply.ok) {
      const candidate = reply.payload['title'];
      title = typeof candidate === 'string' && candidate.trim() ? candidate : null;
    } else {
      processGone = reply.code === 'process-exited';
    }
  } catch {
    title = null;
  }
  recordModelCall({ purpose: 'helper', taskType: 'aux:titleGeneration',
    provider: 'claude', instanceId, outcome: title ? 'success' : 'error' });
  return { title, processGone };
}

/**
 * Returns the title, or null when none was produced. The `helper/claude`
 * ledger row is recorded per request actually sent to a resident session, under
 * the session being named: a chat that found no Claude channel to ask (a
 * stopped session, no Claude session running) makes no request and must leave
 * no row behind.
 *
 * When the process goes away before replying, the replacement process is asked
 * once more within the same wait. The title is only ever requested once per
 * session, so without this an account switch at the start of a session left it
 * with its first-message title for good.
 */
export async function requestLiveTitle(
  source: LiveTitleAdapterSource,
  instanceId: string,
  description: string,
): Promise<string | null> {
  const deadline = Date.now() + RESIDENT_WAIT_MS;
  let replaced: ResidentAdapter | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const channel = await awaitTitleChannel(source, instanceId, deadline, replaced);
    if (!channel) return null;
    if ('ownProvider' in channel) {
      return source.askOwnProvider!(instanceId, channel.ownProvider, description).catch(() => null);
    }
    const { adapter } = channel;
    const { title, processGone } = await askForTitle(adapter, instanceId, description);
    if (!processGone) return title;
    replaced = adapter;
  }
  return null;
}
