import { beforeEach, describe, expect, it } from 'vitest';
import type { NeedsYouMirrorEntry } from '../../shared/types/since-last-looked.types';
import { _resetNeedsYouMirrorForTesting, getNeedsYouMirror, setNeedsYouMirror, setNeedsYouMirrorWindow } from './needs-you-mirror';

const entry = (key: string): NeedsYouMirrorEntry => ({ key, source: 'session', kind: 'answer', title: key, since: 1 });

let mainWindow: object | null;
beforeEach(() => {
  _resetNeedsYouMirrorForTesting();
  mainWindow = {};
  setNeedsYouMirrorWindow(() => mainWindow);
});

describe('the copy of the Needs you list', () => {
  it('is null until a list arrives, then the latest one with its count', () => {
    expect(getNeedsYouMirror()).toBeNull();
    setNeedsYouMirror([entry('a'), entry('b')]);
    expect(getNeedsYouMirror()).toEqual({ count: 2, entries: [entry('a'), entry('b')] });
    setNeedsYouMirror([]);
    expect(getNeedsYouMirror()).toEqual({ count: 0, entries: [] });
  });

  it('is null while there is no main window, including for a list that arrives then', () => {
    setNeedsYouMirror([entry('a')]);
    mainWindow = null;
    expect(getNeedsYouMirror()).toBeNull();
    setNeedsYouMirror([entry('b')]);
    expect(getNeedsYouMirror()).toBeNull();
    mainWindow = {};
    expect(getNeedsYouMirror()).toBeNull();
  });

  it('is null once another window is the main one, until a list arrives from it', () => {
    setNeedsYouMirror([entry('a')]);
    mainWindow = {};
    expect(getNeedsYouMirror()).toBeNull();
    setNeedsYouMirror([entry('b')]);
    expect(getNeedsYouMirror()).toEqual({ count: 1, entries: [entry('b')] });
  });
});
