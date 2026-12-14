import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/types/settings.types';
import { SETTING_SURFACING } from '../../../shared/types/settings-surfacing';
import { RETIRED_SETTING_KEYS } from './settings-retired-keys';

describe('retired setting keys', () => {
  // Startup deletes each of these, so a live setting on the list would lose its saved value at every start.
  it('names no setting the app still has', () => {
    for (const key of RETIRED_SETTING_KEYS) {
      expect(Object.hasOwn(DEFAULT_SETTINGS, key), key).toBe(false);
      expect(Object.hasOwn(SETTING_SURFACING, key), key).toBe(false);
    }
  });
});
