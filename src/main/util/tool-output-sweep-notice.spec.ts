import { beforeEach, describe, expect, it, vi } from 'vitest';

const notify = vi.hoisted(() => vi.fn());
vi.mock('../notifications/notification-service', () => ({ getNotificationService: () => ({ notify }) }));

import { notifyLegacyToolOutputSweep } from './tool-output-sweep-notice';

describe('notifyLegacyToolOutputSweep', () => {
  beforeEach(() => notify.mockReset());

  it('says how many outputs and how many gigabytes were cleared, in plain words', () => {
    notifyLegacyToolOutputSweep({ fileCount: 7042, totalBytes: 1.5 * 1024 ** 3 });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatchObject({
      kind: 'tool-output-cleared',
      body: 'Harness cleared 7042 saved outputs older than a week from the old output folder (1.5 GB).',
    });
  });

  it('uses megabytes for small totals and the singular for one file', () => {
    notifyLegacyToolOutputSweep({ fileCount: 1, totalBytes: 10 * 1024 ** 2 });
    expect(notify.mock.calls[0][0].body).toContain('cleared 1 saved output older');
    expect(notify.mock.calls[0][0].body).toContain('(10 MB)');
  });
});
