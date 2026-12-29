import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = () => void;
/** Weak references only, as Electron keeps: the service alone decides whether a shown notification survives. */
const shown = vi.hoisted(() => [] as WeakRef<{ emit(event: string): void }>[]);

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  Notification: class {
    static isSupported = () => true;
    private readonly handlers = new Map<string, Handler[]>();
    on(event: string, handler: Handler): void {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
    }
    emit(event: string): void { for (const handler of this.handlers.get(event) ?? []) handler(); }
    show(): void { shown.push(new WeakRef(this)); }
  },
}));
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ get: () => 'never' }) }));
import { NotificationService } from './notification-service';

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;

/** A weak reference read in this turn stays alive until the turn ends, so give each collection its own. */
async function clearUnheld(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise(resolve => setTimeout(resolve));
    collectGarbage();
  }
}

describe('desktop notification clicks', () => {
  beforeEach(() => { shown.length = 0; });

  function notify(instanceId?: string): { open: ReturnType<typeof vi.fn> } {
    const service = new NotificationService();
    const open = vi.fn();
    service.setOpenTargetHandler(open);
    service.notify({ kind: 'agent-finished', instanceId, title: 'Agent finished', body: 'Done' });
    return { open };
  }

  it('still opens the session when clicked long after it was shown', async () => {
    const { open } = notify('session-1');
    await clearUnheld();
    shown[0].deref()?.emit('click');
    expect(open).toHaveBeenCalledExactlyOnceWith({ instanceId: 'session-1' });
  });

  it.each(['click', 'close', 'failed'])('lets go of it after %s', async (event) => {
    notify('session-1');
    shown[0].deref()?.emit(event);
    await clearUnheld();
    expect(shown[0].deref()).toBeUndefined();
  });

  it('holds a bounded number, dropping the oldest', async () => {
    for (let i = 0; i <= 200; i++) notify(`session-${i}`);
    await clearUnheld();
    expect(shown[0].deref()).toBeUndefined();
    expect(shown.slice(1).every(ref => ref.deref())).toBe(true);
  });
});
