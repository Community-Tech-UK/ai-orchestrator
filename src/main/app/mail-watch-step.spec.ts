import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import type { HomeBaseService } from '../home-base/home-base-service';
import { getActiveMailWait } from '../instance/instance-continuation-runtime';
import type { InstanceManager } from '../instance/instance-manager';
import { getActiveMailWatchControl, mailWatchHealth, setActiveMailWatchControl } from '../mail-watch/mail-watch-control';
import { getActiveMailWatch, MailWatchHost } from '../mail-watch/mail-watch-host';
import { MailWatchLink } from '../mail-watch/mail-watch-link';
import { buildMailWatchTemplate } from '../mail-watch/mail-watch.test-helpers';
import { runCleanupFunctions } from '../util/cleanup-registry';
import { createMailWatchInitializationStep } from './mail-watch-step';

const fakes = vi.hoisted(() => ({ db: null as unknown, wait: null as unknown, homeBases: null as unknown }));
vi.mock('electron', () => ({ net: { isOnline: () => true }, powerMonitor: { on: vi.fn(), removeListener: vi.fn() }, app: { getPath: () => '/unused', on: vi.fn() } }));
vi.mock('../persistence/rlm-database', async (original) => ({ ...await original<object>(), getRLMDatabase: () => ({ getRawDb: () => fakes.db }) }));
vi.mock('../instance/instance-continuation-runtime', async (original) => ({ ...await original<object>(), getActiveMailWait: () => fakes.wait }));
vi.mock('../home-base/home-base-runtime', () => ({ getHomeBaseService: () => fakes.homeBases }));
vi.mock('../mobile-gateway/mobile-device-registry', () => ({ getMobileDeviceRegistry: () => ({ onDeviceRevoked: () => () => undefined, listDevices: () => [] }) }));
vi.mock('../automations', () => ({ getAutomationRunner: vi.fn(), getAutomationStore: () => ({ list: () => [] }), whenAutomationsRecovered: () => Promise.resolve() }));

const template = useSqliteTemplate(buildMailWatchTemplate);

describe('the email-watching startup step', () => {
  let db: SqliteDriver;
  const start = () => createMailWatchInitializationStep({ getAllInstances: () => [] } as unknown as InstanceManager, { sendToRenderer: vi.fn() }).fn();
  const notStarted = { problems: [{ id: 'not-started', message: expect.stringContaining('could not start email watching') as string, since: expect.any(Number) as number }] };

  beforeEach(() => {
    db = template.open();
    fakes.db = db;
    fakes.wait = { connect: vi.fn(), disconnect: vi.fn() };
    fakes.homeBases = { mailWatchHomeBases: () => ({ names: [], fault: null, note: null }) } satisfies Partial<HomeBaseService>;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await runCleanupFunctions();
    setActiveMailWatchControl(null);
    db.close();
  });

  it('tells the checker on another computer when it could not start, instead of never answering', async () => {
    fakes.wait = null;
    expect(getActiveMailWait()).toBeFalsy();
    expect(mailWatchHealth()).toBeNull();
    expect(start).toThrow('continuation runtime');
    expect(await mailWatchHealth()).toEqual(notStarted);
  });

  it('says so too when only part of it could start, and stops that part', async () => {
    const stopped = vi.spyOn(MailWatchHost.prototype, 'stop');
    vi.spyOn(MailWatchLink.prototype, 'start').mockImplementation(() => { throw new Error('no link'); });
    expect(start).toThrow('no link');
    expect(await mailWatchHealth()).toEqual(notStarted);
    expect([getActiveMailWatch(), getActiveMailWatchControl()]).toEqual([null, null]);
    await vi.waitFor(() => expect(stopped).toHaveBeenCalled());
  });

  it('hands email over even when the saved link to a home base can\'t be read, and says what is wrong', async () => {
    fakes.homeBases = { mailWatchHomeBases: () => ({ names: null, fault: 'Pair it again.', note: null }) };
    const handingOver = vi.spyOn(MailWatchHost.prototype, 'startHandingOver');
    start();
    await vi.waitFor(() => expect(handingOver).toHaveBeenCalled());
    expect((await mailWatchHealth())!.problems).toMatchObject([{ id: 'home-base-link' }]);
  });
});
