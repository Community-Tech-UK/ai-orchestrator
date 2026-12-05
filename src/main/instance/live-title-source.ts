/** Ask the resident Claude process for a title; Harness owns persistence. */
import type { ClaudeControlReply } from '../cli/adapters/claude-control-channel';
import { recordModelCall } from '../core/system/model-call-recorder';

interface ControlCapableAdapter {
  requestControl?: (subtype: string, fields: Record<string, unknown>, timeoutMs: number) => Promise<ClaudeControlReply>;
  getAdapterCapabilities?: () => { residentSession?: boolean };
}

export interface LiveTitleAdapterSource {
  getAdapter(instanceId: string): unknown;
  /**
   * When provided, a Claude session that is still starting is waited for.
   * Without it only an adapter that is resident right now is asked.
   */
  getInstance?(instanceId: string): { provider?: string; status?: string; isRenamed?: boolean } | undefined;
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

function isResident(adapter: ControlCapableAdapter | undefined): adapter is ResidentAdapter {
  return Boolean(adapter?.requestControl && adapter.getAdapterCapabilities?.().residentSession);
}

/** A new instance carries 'auto' (or nothing) until init resolves its provider. */
function isUnresolvedProvider(provider: string | undefined): boolean {
  return !provider || provider === 'auto';
}

/**
 * Resolves the resident adapter, waiting while a Claude session is still being
 * created, including while its provider is still unresolved. Returns undefined
 * when there is none and none is coming: a provider resolved to another CLI, a
 * missing or ended instance, a rename, or the wait ran out. `replaced` is an
 * adapter whose process already went away; only a different one is returned.
 */
async function awaitResidentAdapter(
  source: LiveTitleAdapterSource,
  instanceId: string,
  deadline: number,
  replaced?: ResidentAdapter,
): Promise<ResidentAdapter | undefined> {
  for (;;) {
    const adapter = source.getAdapter(instanceId) as ControlCapableAdapter | undefined;
    const instance = source.getInstance?.(instanceId);
    // The user's name wins: do not spend a request on a title nobody will use.
    if (instance?.isRenamed) return undefined;
    if (isResident(adapter) && adapter !== replaced) return adapter;
    if (!instance || SESSION_GONE.has(instance.status ?? '')) return undefined;
    // `createInstance` seeds the provider as 'auto' and writes the real one
    // later, during init; stop only once it is known not to be Claude.
    if (!isUnresolvedProvider(instance.provider) && instance.provider !== 'claude') return undefined;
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
 * ledger row is recorded per request actually sent to a resident session: a
 * chat with no resident Claude channel (a Codex chat, a stopped session) makes
 * no request and must leave no row behind.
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
    const adapter = await awaitResidentAdapter(source, instanceId, deadline, replaced);
    if (!adapter) return null;
    const { title, processGone } = await askForTitle(adapter, instanceId, description);
    if (!processGone) return title;
    replaced = adapter;
  }
  return null;
}
