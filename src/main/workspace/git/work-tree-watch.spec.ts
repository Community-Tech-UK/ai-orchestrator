import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { watch } = vi.hoisted(() => ({ watch: vi.fn() }));
vi.mock('fs', async importOriginal => ({ ...(await importOriginal<typeof import('fs')>()), watch }));

import { createNativeWorkTreeWatcher } from './work-tree-watch';

describe('createNativeWorkTreeWatcher', () => {
  const repoPath = path.resolve('/repo');
  let native: EventEmitter & { close: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    native = Object.assign(new EventEmitter(), { close: vi.fn() });
    watch.mockReset().mockReturnValue(native);
  });

  it('passes on the full path of each change', () => {
    const onChange = vi.fn();
    createNativeWorkTreeWatcher(repoPath, onChange, vi.fn());
    const listener = watch.mock.calls[0][2] as (event: string, filename: string | null) => void;
    listener('rename', 'a.ts');
    listener('rename', null);
    expect(onChange.mock.calls).toEqual([[path.join(repoPath, 'a.ts')], [repoPath]]);
  });

  it('closes the watch and says it has stopped when it fails after opening', () => {
    const onStopped = vi.fn();
    createNativeWorkTreeWatcher(repoPath, vi.fn(), onStopped);
    expect(onStopped).not.toHaveBeenCalled();
    native.emit('error', new Error('watch failed'));
    expect(native.close).toHaveBeenCalledOnce();
    expect(onStopped).toHaveBeenCalledOnce();
  });

  it('returns null when the watch cannot be opened', () => {
    watch.mockImplementation(() => { throw new Error('too many open files'); });
    expect(createNativeWorkTreeWatcher(repoPath, vi.fn(), vi.fn())).toBeNull();
  });
});
