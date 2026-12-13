import { describe, expect, it } from 'vitest';
import { TestBrowserControlRefusal } from '../main/remote-node/test-browser-control-rpc';
import type { TestBrowserCdpConnection, TestBrowserCdpEvent } from './worker-test-browser-cdp';
import { closeTestBrowserPage, runTestBrowserControl, stopTestBrowserServiceWorker } from './worker-test-browser-control';

const EXTENSION_SCRIPT = `chrome-extension://${'a'.repeat(32)}/background.js`;

interface Call { method: string; params: Record<string, unknown>; sessionId?: string }

function fakeCdp(handler: (call: Call, emit: (event: TestBrowserCdpEvent) => void) => unknown) {
  const calls: Call[] = [];
  const listeners = new Set<(event: TestBrowserCdpEvent) => void>();
  const emit = (event: TestBrowserCdpEvent) => { for (const listener of [...listeners]) listener(event); };
  const cdp: TestBrowserCdpConnection = {
    isClosed: false,
    close: () => undefined,
    onEvent: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    send: async (method, params = {}, sessionId) => {
      const call: Call = { method, params, ...(sessionId ? { sessionId } : {}) };
      calls.push(call);
      return handler(call, emit) as never;
    },
  };
  return { cdp, calls, listeners };
}

const page = (targetId: string, url: string) => ({ targetId, type: 'page', url });

describe('closeTestBrowserPage', () => {
  it('closes the one page with that exact address', async () => {
    const { cdp, calls } = fakeCdp((call) => call.method === 'Target.getTargets'
      ? { targetInfos: [page('t1', 'about:blank'), page('t2', 'http://127.0.0.1:9/a'), { targetId: 'sw', type: 'service_worker', url: 'http://127.0.0.1:9/a' }] }
      : { success: true });
    await expect(closeTestBrowserPage(cdp, 'http://127.0.0.1:9/a')).resolves.toEqual({ action: 'close_tab', closed: true });
    expect(calls.at(-1)).toMatchObject({ method: 'Target.closeTarget', params: { targetId: 't2' } });
  });

  it('refuses when no page has the address, and closes nothing', async () => {
    const { cdp, calls } = fakeCdp(() => ({ targetInfos: [page('t1', 'about:blank')] }));
    await expect(closeTestBrowserPage(cdp, 'http://127.0.0.1:9/a')).rejects.toMatchObject({ code: 'test_browser_page_not_found' });
    expect(calls.map((call) => call.method)).toEqual(['Target.getTargets']);
  });

  it('refuses when two pages share the address, and closes neither', async () => {
    const { cdp, calls } = fakeCdp(() => ({ targetInfos: [page('t1', 'http://127.0.0.1:9/a'), page('t2', 'http://127.0.0.1:9/a')] }));
    await expect(closeTestBrowserPage(cdp, 'http://127.0.0.1:9/a')).rejects.toMatchObject({ code: 'test_browser_page_ambiguous' });
    expect(calls.map((call) => call.method)).toEqual(['Target.getTargets']);
  });

  it('closes the one page on a bare origin when the tab is protected and its full address is hidden', async () => {
    const { cdp, calls } = fakeCdp((call) => call.method === 'Target.getTargets'
      ? { targetInfos: [page('t1', 'about:blank'), page('t2', 'http://localhost:9/signin.html'), page('t3', 'http://127.0.0.1:9/other.html')] }
      : { success: true });
    await expect(closeTestBrowserPage(cdp, 'http://localhost:9/')).resolves.toEqual({ action: 'close_tab', closed: true });
    expect(calls.at(-1)).toMatchObject({ method: 'Target.closeTarget', params: { targetId: 't2' } });
  });

  it('prefers the exact page over the origin fallback, and refuses several pages on a bare origin', async () => {
    const exact = fakeCdp((call) => call.method === 'Target.getTargets'
      ? { targetInfos: [page('t1', 'http://localhost:9/'), page('t2', 'http://localhost:9/b.html')] }
      : { success: true });
    await closeTestBrowserPage(exact.cdp, 'http://localhost:9/');
    expect(exact.calls.at(-1)).toMatchObject({ params: { targetId: 't1' } });

    const several = fakeCdp(() => ({ targetInfos: [page('t1', 'http://localhost:9/a.html'), page('t2', 'http://localhost:9/b.html')] }));
    await expect(closeTestBrowserPage(several.cdp, 'http://localhost:9/')).rejects.toMatchObject({ code: 'test_browser_page_ambiguous' });
    expect(several.calls.map((call) => call.method)).toEqual(['Target.getTargets']);
  });

  it('does not fall back to the origin for an address that has a path', async () => {
    const { cdp, calls } = fakeCdp(() => ({ targetInfos: [page('t1', 'http://localhost:9/b.html')] }));
    await expect(closeTestBrowserPage(cdp, 'http://localhost:9/a.html')).rejects.toMatchObject({ code: 'test_browser_page_not_found' });
    expect(calls.map((call) => call.method)).toEqual(['Target.getTargets']);
  });

  it('refuses an address that is not a URL', async () => {
    const { cdp } = fakeCdp(() => ({ targetInfos: [page('t1', 'http://127.0.0.1:9/a')] }));
    await expect(closeTestBrowserPage(cdp, 'not a url')).rejects.toMatchObject({ code: 'test_browser_page_not_found' });
  });

  it('reports a close the browser declined', async () => {
    const { cdp } = fakeCdp((call) => call.method === 'Target.getTargets'
      ? { targetInfos: [page('t2', 'http://127.0.0.1:9/a')] }
      : { success: false });
    await expect(closeTestBrowserPage(cdp, 'http://127.0.0.1:9/a')).rejects.toBeInstanceOf(TestBrowserControlRefusal);
  });
});

describe('stopTestBrowserServiceWorker', () => {
  const version = (runningStatus: string, versionId = '7', scriptURL = EXTENSION_SCRIPT) => ({ versionId, scriptURL, runningStatus });
  const waits = { workerVersionWaitMs: 15, stopWaitMs: 15 };

  function session(initial: unknown[], onStop?: (emit: (event: TestBrowserCdpEvent) => void) => void) {
    return fakeCdp((call, emit) => {
      switch (call.method) {
        case 'Target.getTargets': return { targetInfos: [page('p1', 'about:blank')] };
        case 'Target.attachToTarget': return { sessionId: 'S' };
        case 'ServiceWorker.enable':
          queueMicrotask(() => emit({ method: 'ServiceWorker.workerVersionUpdated', sessionId: 'S', params: { versions: initial } }));
          return {};
        case 'ServiceWorker.stopWorker': onStop?.(emit); return {};
        default: return {};
      }
    });
  }

  it('stops the extension worker, waits for it to report stopped, then disables and detaches', async () => {
    const { cdp, calls, listeners } = session([version('running'), version('running', '8', 'https://example.test/sw.js')], (emit) => {
      queueMicrotask(() => emit({ method: 'ServiceWorker.workerVersionUpdated', sessionId: 'S', params: { versions: [version('stopping')] } }));
      setTimeout(() => emit({ method: 'ServiceWorker.workerVersionUpdated', sessionId: 'S', params: { versions: [version('stopped')] } }), 2);
    });
    await expect(stopTestBrowserServiceWorker(cdp, waits)).resolves.toEqual({ action: 'stop_service_worker', stopped: true, runningStatus: 'stopped' });
    expect(calls.map((call) => call.method)).toEqual([
      'Target.getTargets', 'Target.attachToTarget', 'ServiceWorker.enable', 'ServiceWorker.stopWorker', 'ServiceWorker.disable', 'Target.detachFromTarget',
    ]);
    expect(calls.find((call) => call.method === 'ServiceWorker.stopWorker')).toMatchObject({ params: { versionId: '7' }, sessionId: 'S' });
    expect(listeners.size).toBe(0);
  });

  it('never stops a worker for a script that is not the extension background script', async () => {
    const { cdp, calls } = session([version('running', '8', 'https://example.test/sw.js'), version('running', '9', `chrome-extension://${'a'.repeat(32)}/other.js`)]);
    await expect(stopTestBrowserServiceWorker(cdp, waits)).rejects.toMatchObject({ code: 'test_browser_service_worker_not_found' });
    expect(calls.some((call) => call.method === 'ServiceWorker.stopWorker')).toBe(false);
    expect(calls.at(-1)?.method).toBe('Target.detachFromTarget');
  });

  it('refuses a worker that is not running', async () => {
    const { cdp, calls } = session([version('stopped')]);
    await expect(stopTestBrowserServiceWorker(cdp, waits)).rejects.toMatchObject({ code: 'test_browser_service_worker_not_running' });
    expect(calls.some((call) => call.method === 'ServiceWorker.stopWorker')).toBe(false);
  });

  it('refuses when two extension workers are running, rather than guess', async () => {
    const { cdp } = session([version('running', '7'), version('running', '8')]);
    await expect(stopTestBrowserServiceWorker(cdp, waits)).rejects.toMatchObject({ code: 'test_browser_service_worker_not_found' });
  });

  it('reports a worker that does not stop in time', async () => {
    const { cdp } = session([version('running')]);
    await expect(stopTestBrowserServiceWorker(cdp, waits)).rejects.toMatchObject({ code: 'test_browser_service_worker_not_stopped' });
  });

  it('needs a page to attach to', async () => {
    const { cdp } = fakeCdp(() => ({ targetInfos: [] }));
    await expect(stopTestBrowserServiceWorker(cdp, waits)).rejects.toMatchObject({ code: 'test_browser_control_unavailable' });
  });

  it('still cleans up when the pipe fails during cleanup', async () => {
    const { cdp } = fakeCdp((call) => {
      if (call.method === 'Target.getTargets') return { targetInfos: [page('p1', 'about:blank')] };
      if (call.method === 'Target.attachToTarget') return { sessionId: 'S' };
      if (call.method === 'ServiceWorker.disable' || call.method === 'Target.detachFromTarget') throw new Error('test_browser_pipe_closed');
      return {};
    });
    await expect(stopTestBrowserServiceWorker(cdp, waits)).rejects.toMatchObject({ code: 'test_browser_service_worker_not_found' });
  });
});

describe('runTestBrowserControl', () => {
  it('routes each action', async () => {
    const { cdp, calls } = fakeCdp(() => ({ targetInfos: [page('t2', 'http://127.0.0.1:9/a')], success: true }));
    await runTestBrowserControl(cdp, { action: 'close_tab', url: 'http://127.0.0.1:9/a' });
    expect(calls.at(-1)?.method).toBe('Target.closeTarget');
  });
});
