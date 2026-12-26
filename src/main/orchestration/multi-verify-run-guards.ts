import type { VerificationRequest } from '../../shared/types/verification.types';
import { resolveCliType, type UnifiedSpawnOptions } from '../cli/adapters/adapter-factory';

/** Thrown inside a run that was cancelled; the run ends quietly. */
export class VerificationCancelledError extends Error {
  constructor(verificationId: string) {
    super(`Verification ${verificationId} was cancelled`);
    this.name = 'VerificationCancelledError';
  }
}

/**
 * Each run's cancel signal, keyed by the request object so an agent call's signal stays aborted after the run
 * settles. A model call stops its adapter on the signal, even one still preparing its call, so a cancelled run
 * never sends another prompt.
 */
export class RunCancels {
  private controllers = new WeakMap<VerificationRequest, AbortController>();

  signal(request: VerificationRequest): AbortSignal {
    return this.controller(request).signal;
  }

  /** Also used when a run ends, so no call it no longer waits for goes on to start. */
  cancel(request: VerificationRequest): void {
    this.controller(request).abort();
  }

  /** A cancelled run does no further model work and never stores a result. */
  throwIfCancelled(request: VerificationRequest): void {
    if (this.signal(request).aborted) throw new VerificationCancelledError(request.id);
  }

  clear(): void {
    this.controllers = new WeakMap<VerificationRequest, AbortController>();
  }

  private controller(request: VerificationRequest): AbortController {
    let controller = this.controllers.get(request);
    if (!controller) {
      controller = new AbortController();
      this.controllers.set(request, controller);
    }
    return controller;
  }
}

/**
 * Stops an adapter the moment `signal` aborts, not only once its call returns: sendMessage awaits its own
 * preparation before it sends anything, and a stop during that wait keeps the prompt from ever being sent.
 * Returns the function that stops listening.
 */
export function stopAdapterOnAbort(signal: AbortSignal, stop: () => void | Promise<void>, onError: (error: unknown) => void): () => void {
  // Starts the stop at once; a stop that throws or rejects goes to onError either way.
  const onAbort = (): void => { new Promise<void>((resolve) => { resolve(stop()); }).catch(onError); };
  signal.addEventListener('abort', onAbort, { once: true });
  return () => signal.removeEventListener('abort', onAbort);
}

/**
 * Counts each run's unfinished work, per run id: the run itself and every model call handed to a provider that
 * has not come back. A run stays "running", and can still be cancelled, until all of it has finished, even after
 * a timeout, a failure or a cancel made the run stop waiting for its calls.
 */
export class UnfinishedRuns {
  private readonly runs = new Map<string, { request: VerificationRequest; count: number }>();

  /** Records one piece of work; the returned function marks it finished and is safe to call more than once. */
  begin(request: VerificationRequest): () => void {
    const run = this.runs.get(request.id) ?? { request, count: 0 };
    run.count += 1;
    this.runs.set(request.id, run);
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      const current = this.runs.get(request.id);
      if (!current) return;
      current.count -= 1;
      if (current.count <= 0) this.runs.delete(request.id);
    };
  }

  /** The request of a run with unfinished work. */
  get(id: string): VerificationRequest | undefined {
    return this.runs.get(id)?.request;
  }

  has(id: string): boolean {
    return this.runs.has(id);
  }

  clear(): void {
    this.runs.clear();
  }
}

/**
 * The stop signal for one agent call: it aborts when the run is cancelled or ends, or when the run gives up on
 * the call (its time limit passed). A call still waiting for its turn then never starts.
 */
export function agentCallStop(runSignal: AbortSignal): { signal: AbortSignal; giveUp: () => void } {
  const givenUp = new AbortController();
  return {
    signal: AbortSignal.any([runSignal, givenUp.signal]),
    giveUp: () => givenUp.abort(new Error('Agent timed out')),
  };
}

/** The `verification:invoke-agent` event fields for one agent call, without its callback. */
export function agentCallFields(
  request: VerificationRequest,
  params: { agentId: string; model: string; systemPrompt: string; userPrompt: string; correlationSuffix?: string },
  context: string | undefined,
) {
  return {
    correlationId: `${request.id}:${params.agentId}${params.correlationSuffix ?? ''}`,
    requestId: request.id,
    instanceId: request.instanceId,
    agentId: params.agentId,
    model: params.model,
    systemPrompt: params.systemPrompt,
    userPrompt: params.userPrompt,
    context,
    ...(request.workingDirectory ? { workingDirectory: request.workingDirectory } : {}),
    // Lets the provider run stop when the coordinator gives up on the call.
    timeoutMs: request.config.timeout,
    ...(request.toolFree ? { toolFree: true } : {}),
  };
}

/**
 * The provider for a merge synthesis. A tool-free request synthesises on Claude, the only adapter with a
 * tool-free plain completion, or not at all; any other request keeps the usual automatic choice.
 */
export async function resolveSynthesisCli(
  request: Pick<VerificationRequest, 'toolFree'>,
  defaultCli: Parameters<typeof resolveCliType>[1],
): Promise<Awaited<ReturnType<typeof resolveCliType>>> {
  const cliType = await resolveCliType(request.toolFree ? 'claude' : 'auto', defaultCli);
  if (request.toolFree && cliType !== 'claude') {
    throw new Error(`A tool-free verification needs Claude for its synthesis; it resolved to ${cliType}, so it was not started.`);
  }
  return cliType;
}

/**
 * The tool options for a merge synthesis. A tool-free request gets a plain completion: no tools, MCP servers or
 * user settings, and no saved session. Read-only tools would still let Claude read whatever the user's settings
 * allow. Any other request keeps read-only tools and, on Claude, no saved session.
 */
export function synthesisToolOptions(
  request: Pick<VerificationRequest, 'toolFree'>,
  cliType: string,
): Pick<UnifiedSpawnOptions, 'plainCompletion' | 'readOnlyReview' | 'noSessionPersistence'> {
  if (request.toolFree) return { plainCompletion: true };
  return { readOnlyReview: true, noSessionPersistence: cliType === 'claude' ? true : undefined };
}
