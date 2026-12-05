import { describe, it, expect, vi } from 'vitest';
import {
  buildFileMenuItems,
  buildMessageContextMenuItems,
  getLinkUrlFromTarget,
  getSelectedTextInItem,
  visibleFailedImages,
  withLinkItem,
  withSelectionItem,
} from './output-stream-context-menu';
import type { DisplayItem } from './display-item.types';
import type { FailedImageRef } from '../../../../shared/types/instance.types';
import type { ContextMenuItem } from '../../shared/components/context-menu/context-menu.component';
import type { LinkedFileTarget } from './output-stream.types';

/**
 * Unit tests for the transcript's right-click context menu builders.
 *
 * The headline behavior: right-clicking a highlighted fragment of a message
 * offers to copy just that fragment, not the whole message.
 */

interface StubSelectionOptions {
  text: string;
  isCollapsed?: boolean;
  /** Containers the selection's single range reports as intersecting. */
  intersects?: unknown[];
  rangeCount?: number;
}

function stubSelection({
  text,
  isCollapsed = false,
  intersects,
  rangeCount = 1,
}: StubSelectionOptions): Selection {
  const range = {
    intersectsNode: (node: unknown) => (intersects ? intersects.includes(node) : true),
  };
  return {
    isCollapsed,
    rangeCount,
    getRangeAt: () => range,
    toString: () => text,
  } as unknown as Selection;
}

/** A right-click target nested inside the given transcript item element. */
function stubEventTarget(container: unknown): EventTarget {
  return { closest: (selector: string) => (selector === '.transcript-item' ? container : null) } as unknown as EventTarget;
}

describe('getSelectedTextInItem', () => {
  const container = { id: 'transcript-item' };

  it('returns the selected text when the selection is inside the clicked item', () => {
    const text = 'git commit -am "feat: thing"';
    expect(
      getSelectedTextInItem(stubEventTarget(container), stubSelection({ text, intersects: [container] })),
    ).toBe(text);
  });

  it('preserves leading whitespace so code-block indentation survives the copy', () => {
    const text = '    const indented = true;';
    expect(
      getSelectedTextInItem(stubEventTarget(container), stubSelection({ text, intersects: [container] })),
    ).toBe(text);
  });

  it('returns "" when there is no selection', () => {
    expect(getSelectedTextInItem(stubEventTarget(container), null)).toBe('');
  });

  it('returns "" for a collapsed caret', () => {
    expect(
      getSelectedTextInItem(stubEventTarget(container), stubSelection({ text: '', isCollapsed: true })),
    ).toBe('');
  });

  it('returns "" when the selection is whitespace only', () => {
    expect(
      getSelectedTextInItem(stubEventTarget(container), stubSelection({ text: '   \n ', intersects: [container] })),
    ).toBe('');
  });

  it('returns "" when the selection lives in a different transcript item', () => {
    const otherContainer = { id: 'other' };
    expect(
      getSelectedTextInItem(
        stubEventTarget(container),
        stubSelection({ text: 'elsewhere', intersects: [otherContainer] }),
      ),
    ).toBe('');
  });

  it('returns "" when the click was not inside a transcript item', () => {
    expect(
      getSelectedTextInItem(stubEventTarget(null), stubSelection({ text: 'anything' })),
    ).toBe('');
  });
});

describe('withSelectionItem', () => {
  const baseItems: ContextMenuItem[] = [
    { label: 'Copy message', action: vi.fn() },
    { label: 'Fork from here', divider: true, action: vi.fn() },
  ];

  it('leaves the menu untouched when nothing is selected', () => {
    expect(withSelectionItem('', baseItems, vi.fn())).toEqual(baseItems);
  });

  it('prepends "Copy selection" and divides it from the existing items', () => {
    const result = withSelectionItem('selected', baseItems, vi.fn());

    expect(result.map((i) => i.label)).toEqual([
      'Copy selection',
      'Copy message',
      'Fork from here',
    ]);
    expect(result[0].divider).toBeUndefined();
    expect(result[1].divider).toBe(true);
  });

  it('does not mutate the items it was given', () => {
    withSelectionItem('selected', baseItems, vi.fn());

    expect(baseItems[0].divider).toBeUndefined();
  });

  it('copies the text captured at menu-build time, not the live selection', () => {
    const copySelection = vi.fn();
    const result = withSelectionItem('captured at open', baseItems, copySelection);

    result[0].action();

    expect(copySelection).toHaveBeenCalledWith('captured at open');
  });

  it('returns a lone "Copy selection" entry when there are no other items', () => {
    const result = withSelectionItem('selected', [], vi.fn());

    expect(result.map((i) => i.label)).toEqual(['Copy selection']);
  });
});

describe('getLinkUrlFromTarget', () => {
  /** Render `html` and return the element matching `selector` inside it. */
  function renderTarget(html: string, selector: string): Element {
    const host = document.createElement('div');
    host.innerHTML = html;
    const target = host.querySelector(selector);
    if (!target) throw new Error(`No element matches ${selector}`);
    return target;
  }

  it('returns the address, not the text, of a right-clicked web link', () => {
    const link = renderTarget(
      '<a href="https://secure.backblaze.com/billing.htm?enterPaymentMethod=true">add a card</a>',
      'a',
    );
    expect(getLinkUrlFromTarget(link)).toBe('https://secure.backblaze.com/billing.htm?enterPaymentMethod=true');
  });

  it('finds the link when the click lands on formatting inside it', () => {
    const bold = renderTarget('<a href="http://example.com/docs"><strong>docs</strong></a>', 'strong');
    expect(getLinkUrlFromTarget(bold)).toBe('http://example.com/docs');
  });

  it('returns "" when the click is not on a link', () => {
    expect(getLinkUrlFromTarget(renderTarget('<p>plain text</p>', 'p'))).toBe('');
    expect(getLinkUrlFromTarget(null)).toBe('');
  });

  it('returns "" for links that are not web addresses', () => {
    expect(getLinkUrlFromTarget(renderTarget('<a href="docs/plan.md">plan</a>', 'a'))).toBe('');
    expect(getLinkUrlFromTarget(renderTarget('<a href="#section">jump</a>', 'a'))).toBe('');
    expect(getLinkUrlFromTarget(renderTarget('<a href="javascript:void(0)">x</a>', 'a'))).toBe('');
  });
});

describe('withLinkItem', () => {
  const baseItems: ContextMenuItem[] = [
    { label: 'Copy message', action: vi.fn() },
    { label: 'Fork from here', divider: true, action: vi.fn() },
  ];

  it('leaves the menu untouched when the click was not on a link', () => {
    expect(withLinkItem('', baseItems, vi.fn())).toEqual(baseItems);
  });

  it('puts "Copy link" first, divided from the message actions', () => {
    const result = withLinkItem('https://example.com', baseItems, vi.fn());

    expect(result.map((i) => i.label)).toEqual(['Copy link', 'Copy message', 'Fork from here']);
    expect(result[0].divider).toBeUndefined();
    expect(result[1].divider).toBe(true);
    expect(baseItems[0].divider).toBeUndefined();
  });

  it('copies the link address', () => {
    const copyLink = vi.fn();
    withLinkItem('https://example.com/a', baseItems, copyLink)[0].action();

    expect(copyLink).toHaveBeenCalledWith('https://example.com/a');
  });

  it('sits above "Copy selection" when the link is inside a selection', () => {
    const withSelection = withSelectionItem('selected', baseItems, vi.fn());
    const result = withLinkItem('https://example.com', withSelection, vi.fn());

    expect(result.map((i) => i.label)).toEqual(['Copy link', 'Copy selection', 'Copy message', 'Fork from here']);
  });
});

describe('buildFileMenuItems', () => {
  const localTarget: LinkedFileTarget = {
    rawPath: 'src/app.ts',
    resolvedPath: '/repo/src/app.ts',
    displayPath: 'src/app.ts',
    canUseLocalFileActions: true,
  };

  it('labels the file-manager entry with the supplied system label', () => {
    const items = buildFileMenuItems(localTarget, 'Finder', {
      copyPath: vi.fn(),
      copyFile: vi.fn(),
      openInFileManager: vi.fn(),
    });

    expect(items.map((i) => i.label)).toEqual(['Copy path', 'Copy file', 'Open in Finder']);
    expect(items.every((i) => !i.disabled && !i.disabledReason)).toBe(true);
  });

  it('disables the file-touching entries when local file actions are unavailable', () => {
    const items = buildFileMenuItems(
      { ...localTarget, canUseLocalFileActions: false },
      'Finder',
      { copyPath: vi.fn(), copyFile: vi.fn(), openInFileManager: vi.fn() },
    );

    // Copying the path text still works for a remote instance's files.
    expect(items[0].disabledReason).toBeUndefined();
    expect(items[1].disabledReason).toBe('This path is unavailable on this computer.');
    expect(items[2].disabledReason).toBe('This path is unavailable on this computer.');
  });

  it('wires each entry to its own action', () => {
    const actions = {
      copyPath: vi.fn(),
      copyFile: vi.fn(),
      openInFileManager: vi.fn(),
    };
    const items = buildFileMenuItems(localTarget, 'Finder', actions);

    items.forEach((i) => i.action());

    expect(actions.copyPath).toHaveBeenCalledTimes(1);
    expect(actions.copyFile).toHaveBeenCalledTimes(1);
    expect(actions.openInFileManager).toHaveBeenCalledTimes(1);
  });
});

describe('buildMessageContextMenuItems', () => {
  it('keeps Council prefill and the session second opinion as independent actions', () => {
    const askOtherModels = vi.fn();
    const requestReview = vi.fn();
    const item = {
      id: 'item-answer', type: 'message', bufferIndex: 3,
      message: { id: 'answer', type: 'assistant', content: 'An answer' },
    } as DisplayItem;
    const items = buildMessageContextMenuItems(item, {
      copyMessage: vi.fn(), forkFromHere: vi.fn(), askOtherModels, requestReview,
    });
    expect(items.map(entry => entry.label)).toEqual([
      'Copy message', 'Fork from here', 'Get a second opinion', 'Ask other models about this reply',
    ]);
    items[3].action();
    expect(askOtherModels).toHaveBeenCalledOnce();
    expect(requestReview).not.toHaveBeenCalled();
    items[2].action();
    expect(requestReview).toHaveBeenCalledOnce();
    expect(askOtherModels).toHaveBeenCalledOnce();
  });

  it('offers Council after copy and fork for assistant replies and invokes the supplied action', () => {
    const item = {
      id: 'item-answer', type: 'message', bufferIndex: 3,
      message: { id: 'answer', type: 'assistant', content: 'An answer' },
    } as DisplayItem;
    const askOtherModels = vi.fn();
    const items = buildMessageContextMenuItems(item, {
      copyMessage: vi.fn(), forkFromHere: vi.fn(), askOtherModels,
    });
    expect(items.map((entry) => entry.label)).toEqual([
      'Copy message', 'Fork from here', 'Ask other models about this reply',
    ]);
    items[2].action();
    expect(askOtherModels).toHaveBeenCalledOnce();
  });

  it('does not offer Council for user messages even with an action', () => {
    const item = {
      id: 'item-user', type: 'message', bufferIndex: 0,
      message: { id: 'user', type: 'user', content: 'A question' },
    } as DisplayItem;
    const items = buildMessageContextMenuItems(item, {
      copyMessage: vi.fn(), forkFromHere: vi.fn(), askOtherModels: vi.fn(),
    });
    expect(items.map((entry) => entry.label)).toEqual(['Copy message', 'Fork from here']);
  });

  it('offers Council for the answer in a thought group', () => {
    const item = {
      id: 'thought', type: 'thought-group', bufferIndex: 2,
      response: { id: 'answer', type: 'assistant', content: 'An answer' },
    } as DisplayItem;
    expect(buildMessageContextMenuItems(item, {
      copyMessage: vi.fn(), forkFromHere: vi.fn(), askOtherModels: vi.fn(),
    }).at(-1)?.label).toBe('Ask other models about this reply');
  });

  it('offers copy and fork for a user message with a buffer index', () => {
    const item = {
      id: 'item-1',
      type: 'message',
      bufferIndex: 3,
      message: { id: 'm1', type: 'user', content: 'hello' },
    } as DisplayItem;
    const actions = { copyMessage: vi.fn(), forkFromHere: vi.fn() };
    const items = buildMessageContextMenuItems(item, actions);
    expect(items.map((entry) => entry.label)).toEqual(['Copy message', 'Fork from here']);
    items[0].action();
    items[1].action();
    expect(actions.copyMessage).toHaveBeenCalledTimes(1);
    expect(actions.forkFromHere).toHaveBeenCalledTimes(1);
  });
});

it('offers a manual second opinion only for an assistant reply and invokes the supplied action', () => {
  const requestReview = vi.fn();
  const actions = { copyMessage: vi.fn(), forkFromHere: vi.fn(), requestReview };
  const item = { id: 'reply', type: 'message', message: { id: 'reply', type: 'assistant', content: 'answer' } } as DisplayItem;
  const entry = buildMessageContextMenuItems(item, actions).find(row => row.label === 'Get a second opinion');
  expect(entry).toBeDefined(); entry!.action(); expect(requestReview).toHaveBeenCalledOnce();
  item.message!.type = 'user';
  expect(buildMessageContextMenuItems(item, actions).some(row => row.label === 'Get a second opinion')).toBe(false);
});

describe('visibleFailedImages', () => {
  it('hides unsupported bare-URL inferences and keeps markdown failures', () => {
    const failures = [
      { src: 'https://example.com/a.png', kind: 'remote', reason: 'unsupported', message: 'a', origin: 'bare' },
      { src: 'https://example.com/b.png', kind: 'remote', reason: 'unsupported', message: 'b', origin: 'markdown' },
      { src: 'https://example.com/c.png', kind: 'remote', reason: 'fetch_failed', message: 'c' },
    ] as FailedImageRef[];
    expect(visibleFailedImages(failures).map((failure) => failure.src)).toEqual([
      'https://example.com/b.png',
      'https://example.com/c.png',
    ]);
  });
});
