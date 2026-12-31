import type { Automation, CreateAutomationInput } from '../../shared/types/automation.types';
import { MailRefusal } from '../mail-watch/mail-refusal';
import type { MailCountingJobs } from '../mail-watch/mail-watch-control';
import type { AutomationStore } from './automation-store';

/** Also how one is recognised, so asking twice gives the same job. */
const PROMPT = 'This job only gives an email rule something to count for. It is not meant to run. Do nothing and finish.';

/**
 * A rule always belongs to a job. This one exists only so that a folder on trial can count: it is switched off, which
 * refuses every kind of start, and its last day has passed, so switching it on by mistake gives it no run either.
 */
export function createCountingJobs(deps: {
  store(): Pick<AutomationStore, 'list'>;
  create(input: CreateAutomationInput): Promise<Automation | null>;
  workingDirectory: string;
}): MailCountingJobs {
  const addOne = async (name: string): Promise<{ id: string; added: boolean }> => {
    const same = (await deps.store().list({ limit: 1_000 })).find((job) => job.name === name);
    if (same && same.action.prompt === PROMPT && !same.enabled) return { id: same.id, added: false };
    if (same) throw new MailRefusal(`There is already a job called "${name}". Choose another name.`);
    const job = await deps.create({
      name, description: 'Switched off on purpose. It only lets an email rule count matches, and never runs.', enabled: false,
      schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC', endsAt: Date.now() }, missedRunPolicy: 'skip', concurrencyPolicy: 'skip',
      action: { prompt: PROMPT, workingDirectory: deps.workingDirectory },
    });
    if (!job) throw new Error('The counting job was not saved.');
    return { id: job.id, added: true };
  };
  // One at a time, so that two requests for the same name can't both find it missing.
  let last: Promise<unknown> = Promise.resolve();
  return {
    add(name) {
      const added = last.then(() => addOne(name));
      last = added.catch(() => undefined);
      return added;
    },
  };
}
