import { afterEach, describe, expect, it } from 'vitest';
import { loadStatusFilter, saveStatusFilter } from './instance-list-preferences';

describe('loadStatusFilter', () => {
  afterEach(() => localStorage.clear());

  it('loads a saved raw status as all, because no control can set one any more', () => {
    for (const raw of ['active', 'busy', 'error', 'idle', 'waiting_for_input', 'waiting_for_permission']) {
      saveStatusFilter(raw);
      expect(loadStatusFilter(), raw).toBe('all');
    }
  });

  it('keeps every value the tabs can set', () => {
    for (const value of ['all', 'attn:needs-you', 'attn:working', 'attn:idle']) {
      saveStatusFilter(value);
      expect(loadStatusFilter(), value).toBe(value);
    }
  });

  it('loads all when nothing is saved', () => {
    expect(loadStatusFilter()).toBe('all');
  });
});
