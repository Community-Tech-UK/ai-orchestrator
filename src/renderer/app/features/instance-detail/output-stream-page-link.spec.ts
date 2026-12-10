import { describe, expect, it, vi } from 'vitest';
import { OutputStreamComponent } from './output-stream.component';

describe('OutputStreamComponent Harness page link clicks', () => {
  function setup(html: string) {
    const container = document.createElement('div');
    container.innerHTML = html;
    const navigateByUrl = vi.fn().mockResolvedValue(true);
    // Exercise the actual listener without starting unrelated transcript effects.
    const component = Object.assign(Object.create(OutputStreamComponent.prototype), {
      getViewportElement: () => container,
      router: { navigateByUrl },
    }) as { setupDelegatedClickHandler(): { cleanup: () => void } };
    const binding = component.setupDelegatedClickHandler();
    return { container, navigateByUrl, binding };
  }

  it('opens the page inside the app instead of following the link', () => {
    const { container, navigateByUrl, binding } = setup(
      '<a href="/settings#provider-accounts" data-app-route="/settings#provider-accounts">Settings → <b>Accounts</b></a>',
    );
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    container.querySelector('b')!.dispatchEvent(event);

    expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/settings#provider-accounts');
    expect(event.defaultPrevented).toBe(true);
    binding.cleanup();
  });

  it('ignores a route Harness did not produce', () => {
    const { container, navigateByUrl, binding } = setup('<a href="/campaigns" data-app-route="/campaigns">x</a>');
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    container.querySelector('a')!.dispatchEvent(event);

    expect(navigateByUrl).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    binding.cleanup();
  });
});
