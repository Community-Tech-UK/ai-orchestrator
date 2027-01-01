import { describe, expect, it } from 'vitest';
import { withAutomationVisibility } from './instance-automation-metadata';

describe('withAutomationVisibility', () => {
  it('folds the stamp into existing metadata', () => {
    expect(withAutomationVisibility({ automationHidden: true }, { automationRevealed: true })).toEqual({
      automationHidden: true,
      automationRevealed: true,
    });
  });

  it('creates metadata when the instance had none', () => {
    expect(withAutomationVisibility(undefined, { automationRevealed: true })).toEqual({ automationRevealed: true });
  });

  it('retains a takeover even if the hidden flag arrives later', () => {
    expect(withAutomationVisibility({ automationRevealed: true }, { automationHidden: true })).toEqual({
      automationHidden: true,
      automationRevealed: true,
    });
  });

  it('preserves the stamp on updates that do not carry it', () => {
    const metadata = { automationHidden: true, automationRevealed: true };
    expect(withAutomationVisibility(metadata, {})).toBe(metadata);
  });

  it('returns metadata untouched when there is no stamp', () => {
    const metadata = { automationHidden: true };
    expect(withAutomationVisibility(metadata, {})).toBe(metadata);
    expect(withAutomationVisibility(undefined, {})).toBeUndefined();
  });
});
