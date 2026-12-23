import { Injectable } from '@angular/core';
import { Preferences } from '@capacitor/preferences';
import { parseNewSessionDraft, serializeNewSessionDraft, type NewSessionDraft } from '../../core/draft-store';

export type SessionChoice = Pick<NewSessionDraft, 'provider' | 'model' | 'reasoningEffort'>;

const keyFor = (hostId: string) => `mobile.last-session-choice.${hostId}`;

/**
 * The provider, model and reasoning of the last session started from this phone,
 * per paired host. The next new session starts on them instead of the desktop's
 * own last pick. The account is left out: Harness chooses that afresh each time.
 */
@Injectable({ providedIn: 'root' })
export class LastSessionChoiceService {
  async load(hostId: string): Promise<SessionChoice | null> {
    if (!hostId) return null;
    try {
      const { value } = await Preferences.get({ key: keyFor(hostId) });
      return value ? parseNewSessionDraft(value) : null;
    } catch { return null; /* Preferences is unavailable in the browser preview. */ }
  }

  async save(hostId: string, { provider, model, reasoningEffort }: SessionChoice): Promise<void> {
    if (!hostId) return;
    const value = serializeNewSessionDraft({ text: '', directory: '', provider, model, reasoningEffort });
    try { await Preferences.set({ key: keyFor(hostId), value }); }
    catch { /* Preferences is unavailable in the browser preview. */ }
  }
}
