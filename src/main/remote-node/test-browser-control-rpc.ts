import { z } from 'zod/v4';

/**
 * Wire contract for `browser.testBrowser.control`: two actions on a disposable worker's own test browser, used only
 * by a live-test copy's capability probes. Shared by the coordinator (which refuses early) and the worker (which is
 * the authority and re-checks everything).
 *
 * - `close_tab` closes one page inside Chrome the way a person closing the tab does (DevTools `Target.closeTarget`),
 *   so the extension sees `tabs.onRemoved` and the gateway row only goes at the next inventory.
 * - `stop_service_worker` stops the extension's service worker (DevTools `ServiceWorker.stopWorker`), which keeps
 *   `chrome.storage.session`, unlike an extension reload.
 */

export const TEST_BROWSER_CONTROL_TIMEOUT_MS = 20_000;

export const TestBrowserControlParamsSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('close_tab'),
    /** The page's exact address; the worker closes it only when exactly one page has it. */
    url: z.string().min(1).max(2048),
  }).strict(),
  z.object({ action: z.literal('stop_service_worker') }).strict(),
]);
export type TestBrowserControlParams = z.infer<typeof TestBrowserControlParamsSchema>;

export const TestBrowserControlResultSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('close_tab'), closed: z.literal(true) }).strict(),
  z.object({
    action: z.literal('stop_service_worker'),
    stopped: z.literal(true),
    /** The running status the browser reported after the stop (for example `stopped`). */
    runningStatus: z.string().max(40),
  }).strict(),
]);
export type TestBrowserControlResult = z.infer<typeof TestBrowserControlResultSchema>;

/** A refusal the worker can name to the coordinator without a path, URL or page content. */
export type TestBrowserControlRefusalCode =
  | 'test_browser_not_running'
  | 'test_browser_control_unavailable'
  | 'test_browser_page_not_found'
  | 'test_browser_page_ambiguous'
  | 'test_browser_service_worker_not_found'
  | 'test_browser_service_worker_not_running'
  | 'test_browser_control_busy'
  | 'test_browser_service_worker_not_stopped'
  | 'test_browser_control_timeout';

export class TestBrowserControlRefusal extends Error {
  constructor(readonly code: TestBrowserControlRefusalCode) {
    super(`test_browser_control_refused:${code}`);
    this.name = 'TestBrowserControlRefusal';
  }
}
