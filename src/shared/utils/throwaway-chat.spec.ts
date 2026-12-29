import { describe, expect, it } from 'vitest';
import { isInTemporaryFolder, isThrowawayChat } from './throwaway-chat';

describe('throwaway chats', () => {
  it.each(['/tmp/check', '/private/tmp/aio-review-check/one', '/var/folders/0n/x/T/check', '/private/var/folders/0n/x/T/check'])(
    'counts %s as temporary', (folder) => expect(isInTemporaryFolder(folder, '/tmp')).toBe(true));

  it.each(['/tmp', '/tmp/', '/tmpfiles/site', '/Users/me/work/tmp/site', '/Users/me/work/site', '/var/www/site'])(
    'does not count %s as temporary', (folder) => expect(isInTemporaryFolder(folder, '/tmp')).toBe(false));

  it('recognises the configured temporary directory on Windows and keeps sibling projects visible', () => {
    const root = 'D:\\Local\\Temp\\';
    expect(isInTemporaryFolder('D:\\Local\\Temp\\one', root)).toBe(true);
    expect(isInTemporaryFolder('d:\\local\\temp\\two', 'D:/Local/Temp')).toBe(true);
    expect(isInTemporaryFolder('D:\\Local\\Temp', root)).toBe(false);
    expect(isInTemporaryFolder('D:\\Local\\Templates\\site', root)).toBe(false);
    expect(isInTemporaryFolder('D:\\work\\site', 'D:\\')).toBe(false);
    expect(isInTemporaryFolder('/work/site', '/')).toBe(false);
  });

  it('stops being one once the person takes it over, and never covers an automation', () => {
    expect(isThrowawayChat({ automationHidden: true })).toBe(true);
    expect(isThrowawayChat({ automationHidden: true, automationRevealed: true })).toBe(false);
    expect(isThrowawayChat({ automationHidden: true, automationId: 'a1' })).toBe(false);
    expect(isThrowawayChat(undefined)).toBe(false);
  });
});
