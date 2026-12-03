import { AsyncLocalStorage } from 'async_hooks';

interface OwnedGroup {
  terminate: () => void;
  killNow: () => void;
}

interface ExecutionScope {
  controller: AbortController;
  pending: Set<Promise<void>>;
  cleanupErrors: string[];
}

const execution = new AsyncLocalStorage<ExecutionScope>();
const groups = new Set<OwnedGroup>();
const exitBackstop = (): void => { for (const group of groups) group.killNow(); };

export function executionSignal(): AbortSignal | undefined {
  return execution.getStore()?.controller.signal;
}

export function throwIfStopped(): void {
  const scope = execution.getStore();
  scope?.controller.signal.throwIfAborted();
  if (scope?.cleanupErrors.length) {
    throw new Error(`Benchmark subprocess cleanup failed: ${scope.cleanupErrors.join('; ')}`);
  }
}

/** Keep ownership until the child result AND its raw log have settled. */
export function registerOwnedProcess(group: OwnedGroup): (cleanupError?: string) => void {
  const scope = execution.getStore();
  if (!scope) throw new Error('Benchmark subprocess started without an execution scope.');
  throwIfStopped();
  let complete!: () => void;
  const done = new Promise<void>((resolve) => { complete = resolve; });
  scope.pending.add(done);
  if (groups.size === 0) process.on('exit', exitBackstop);
  groups.add(group);
  const cancel = (): void => group.terminate();
  scope.controller.signal.addEventListener('abort', cancel, { once: true });
  return (cleanupError) => {
    if (cleanupError) scope.cleanupErrors.push(cleanupError);
    scope.controller.signal.removeEventListener('abort', cancel);
    scope.pending.delete(done);
    groups.delete(group);
    if (groups.size === 0) process.removeListener('exit', exitBackstop);
    complete();
  };
}

/** CLI commands return 130 through onStop; standalone children retain native signal exits. */
export async function withExecutionScope<T>(operation: () => Promise<T>, onStop?: () => Promise<T>): Promise<T> {
  if (execution.getStore()) {
    throwIfStopped();
    return operation();
  }
  const scope: ExecutionScope = { controller: new AbortController(), pending: new Set(), cleanupErrors: [] };
  let received: 'SIGINT' | 'SIGTERM' | undefined;
  const stop = (signal: 'SIGINT' | 'SIGTERM'): void => {
    received ??= signal;
    scope.controller.abort(new Error('benchmark stop requested'));
  };
  const interrupt = (): void => stop('SIGINT');
  const terminate = (): void => stop('SIGTERM');
  const removeListeners = (): void => {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', terminate);
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  try {
    return await execution.run(scope, async () => {
      const result = await operation();
      throwIfStopped();
      return result;
    });
  } catch (error) {
    if (!scope.controller.signal.aborted) throw error;
    await Promise.all(scope.pending);
    removeListeners();
    if (scope.cleanupErrors.length) {
      throw new Error(`Could not stop benchmark subprocesses; helper models were not restored: ${scope.cleanupErrors.join('; ')}`);
    }
    if (onStop) return onStop(); // Outside the cancelled scope: only deliberate cleanup may start.
    process.kill(process.pid, received!);
    throw error;
  } finally {
    removeListeners();
  }
}
