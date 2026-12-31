import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  shown: [] as unknown[],
  overlayCalls: [] as [unknown, string][],
  focused: false,
  appListeners: new Map<string, () => void>(),
  classes: {} as {
    Notification: new (options: { title: string; body: string; silent?: boolean }) => import('node:events').EventEmitter & { show(): void };
    BrowserWindow: new () => { setOverlayIcon?: (overlay: unknown, description: string) => void; isDestroyed(): boolean };
  },
}));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class Notification extends EventEmitter {
    static isSupported = () => true;
    title: string;
    body: string;
    silent: boolean;
    constructor(options: { title: string; body: string; silent?: boolean }) {
      super();
      this.title = options.title;
      this.body = options.body;
      this.silent = options.silent ?? false;
    }
    show(): void { fake.shown.push(this); }
  }
  class BrowserWindow {
    static getAllWindows = () => [];
    static getFocusedWindow = () => (fake.focused ? {} : null);
    setOverlayIcon(overlay: unknown, description: string): void { fake.overlayCalls.push([overlay, description]); }
    isDestroyed(): boolean { return false; }
  }
  fake.classes = { Notification, BrowserWindow };
  return {
    Notification, BrowserWindow,
    app: {
      on: (name: string, listener: () => void) => fake.appListeners.set(name, listener),
      removeListener: (name: string) => fake.appListeners.delete(name),
      setBadgeCount: () => true,
    },
    nativeImage: { createFromBitmap: () => 'dot' },
  };
});
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ get: () => 'never' }) }));
vi.mock('../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));

import { NotificationService } from '../notifications/notification-service';
import { AttentionBadge, getAttentionBadge } from './attention-badge';
import {
  _resetLiveTestDesktopAlertsForTesting,
  clickLiveTestNotification,
  installLiveTestDesktopAlertRecorder,
  liveTestNotifications,
  liveTestOverlayChanges,
} from './live-test-desktop-alerts';

/** Raises the alert the way the app does: through the real service and its real Electron port. */
function alert(title: string, options: { onClick?: () => void } = {}): NotificationService {
  const service = new NotificationService();
  service.notify({ kind: 'input-required', title, body: 'Open the session to answer.', onClick: options.onClick });
  return service;
}

describe('live-test desktop alert recorder', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  let time = 0;

  beforeEach(() => {
    fake.shown.length = 0;
    fake.overlayCalls.length = 0;
    fake.focused = false;
    time = 0;
    installLiveTestDesktopAlertRecorder(() => ++time);
  });
  afterEach(() => {
    AttentionBadge._resetForTesting();
    _resetLiveTestDesktopAlertsForTesting();
    Object.defineProperty(process, 'platform', platform);
  });

  it('records the wording of an alert the app shows, and still shows it', () => {
    alert('Session A needs you');
    expect(liveTestNotifications()).toEqual([{
      id: expect.any(String), title: 'Session A needs you', body: 'Open the session to answer.', silent: true,
      clickable: false, outcome: 'requested', error: null, at: 1,
    }]);
    expect(fake.shown).toHaveLength(1);
  });

  it('records whether the operating system took the alert or refused it', () => {
    alert('first');
    alert('second');
    const [first, second] = fake.shown as import('node:events').EventEmitter[];
    first.emit('show', {});
    second.emit('failed', {}, 'toast rejected');
    expect(liveTestNotifications().map(({ outcome, error }) => [outcome, error])).toEqual([['shown', null], ['failed', 'toast rejected']]);
  });

  it('runs the click action the app attached, for that notification only', () => {
    const first = vi.fn();
    const second = vi.fn();
    alert('first', { onClick: first });
    alert('second', { onClick: second });
    const [record] = liveTestNotifications();
    expect(record.clickable).toBe(true);
    clickLiveTestNotification(record.id);
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
  });

  it('runs the open-the-session handler for an alert that names a session', () => {
    const open = vi.fn();
    const service = new NotificationService();
    service.setOpenTargetHandler(open);
    service.notify({ kind: 'input-required', instanceId: 'session-7', title: 'Needs you', body: 'b' });
    clickLiveTestNotification(liveTestNotifications()[0].id);
    expect(open).toHaveBeenCalledExactlyOnceWith({ instanceId: 'session-7' });
  });

  it('refuses an unknown id and an alert with no click action', () => {
    const clicked = vi.fn();
    alert('plain');
    alert('clickable', { onClick: clicked });
    expect(() => clickLiveTestNotification('made-up')).toThrow('No notification with that id');
    expect(() => clickLiveTestNotification(liveTestNotifications()[0].id)).toThrow('has no click action');
    expect(clicked).not.toHaveBeenCalled();
  });

  it('keeps only the last 50 alerts and refuses to click a dropped one', () => {
    const oldest = vi.fn();
    alert('oldest', { onClick: oldest });
    const droppedId = liveTestNotifications()[0].id;
    for (let index = 0; index < 50; index++) alert(`later ${index}`);
    expect(liveTestNotifications()).toHaveLength(50);
    expect(liveTestNotifications()[0].title).toBe('later 0');
    expect(() => clickLiveTestNotification(droppedId)).toThrow('No notification with that id');
    expect(oldest).not.toHaveBeenCalled();
  });

  it('records each change of the taskbar overlay the badge makes, including the clear on focus', () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    const window = new fake.classes.BrowserWindow();
    const badge = getAttentionBadge();
    badge.setWindowProvider(() => window as never);
    badge.setCount(2);
    badge.setCount(2);
    fake.focused = true;
    fake.appListeners.get('browser-window-focus')!();
    fake.focused = false;
    fake.appListeners.get('browser-window-blur')!();
    badge.setCount(1);
    expect(liveTestOverlayChanges().map(({ description, icon }) => [description, icon])).toEqual([
      ['2 things need you', true], ['', false], ['2 things need you', true], ['1 thing needs you', true],
    ]);
    // Every call still reached the window.
    expect(fake.overlayCalls).toHaveLength(5);
  });

  it('records no overlay change that Electron refused, and still lets the caller see the error', () => {
    _resetLiveTestDesktopAlertsForTesting();
    const prototype = fake.classes.BrowserWindow.prototype;
    const setOverlayIcon = prototype.setOverlayIcon;
    prototype.setOverlayIcon = () => { throw new Error('window gone'); };
    try {
      installLiveTestDesktopAlertRecorder();
      expect(() => new fake.classes.BrowserWindow().setOverlayIcon!('dot', '1 thing needs you')).toThrow('window gone');
      expect(liveTestOverlayChanges()).toEqual([]);
    } finally {
      _resetLiveTestDesktopAlertsForTesting();
      prototype.setOverlayIcon = setOverlayIcon;
    }
  });

  it('wraps once, and puts Electron back when reset', () => {
    installLiveTestDesktopAlertRecorder();
    alert('once');
    expect(liveTestNotifications()).toHaveLength(1);
    _resetLiveTestDesktopAlertsForTesting();
    alert('after');
    new fake.classes.BrowserWindow().setOverlayIcon!(null, 'x');
    expect(liveTestNotifications()).toEqual([]);
    expect(liveTestOverlayChanges()).toEqual([]);
    expect(fake.shown).toHaveLength(2);
  });

  it('records alerts where Electron has no taskbar overlay to set', () => {
    _resetLiveTestDesktopAlertsForTesting();
    const prototype = fake.classes.BrowserWindow.prototype;
    const setOverlayIcon = prototype.setOverlayIcon;
    delete prototype.setOverlayIcon;
    try {
      installLiveTestDesktopAlertRecorder();
      expect(prototype.setOverlayIcon).toBeUndefined();
      alert('no overlay here');
      expect(liveTestNotifications()).toHaveLength(1);
    } finally {
      _resetLiveTestDesktopAlertsForTesting();
      prototype.setOverlayIcon = setOverlayIcon;
    }
  });
});
