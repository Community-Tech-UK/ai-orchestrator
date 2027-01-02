import { describe, expect, it } from 'vitest';
import type { MobileMessageDto } from './models';
import { TranscriptStore } from './transcript-store';

function send(id: string): MobileMessageDto {
  return { type: 'user', content: 'continue', id, timestamp: 10 };
}

describe('Replaying the mobile transcript during a send', () => {
  it('keeps a pending send through a refresh and replaces only its own bubble on replay', async () => {
    const store = new TranscriptStore();
    store.appendMessage('a', send('local-mobile-second'));
    await store.loadMessages('a', async () => [send('mobile-first')], () => true);
    expect(store.messagesFor('a').map(row => row.id)).toEqual(['mobile-first', 'local-mobile-second']);
    await store.resumeMessages('a', async () => ({
      messages: [send('mobile-first'), send('mobile-second')],
      meta: { fromSeq: 0, returned: 2, maxSeq: 1, hasMore: false },
    }), async () => [], () => true);
    expect(store.messagesFor('a').map(row => row.id)).toEqual(['mobile-first', 'mobile-second']);
  });

  it('merges an HTTP receipt that overtakes the socket without duplicating the local echo', async () => {
    const store = new TranscriptStore();
    const load = store.loadMessages('a', async () => [{ ...send('mobile-id'), timestamp: 20 }], () => true);
    store.appendMessage('a', send('local-mobile-id'));
    await load;
    expect(store.messagesFor('a')).toEqual([{ ...send('mobile-id'), timestamp: 20 }]);
  });

  it('never collapses different user messages with identical text and timestamps', async () => {
    const store = new TranscriptStore();
    store.appendMessage('a', send('mobile-first'));
    await store.resumeMessages('a', async () => ({
      messages: [send('mobile-second')], meta: { fromSeq: 0, returned: 1, maxSeq: 1, hasMore: false },
    }), async () => [], () => true);
    expect(store.messagesFor('a').map(row => row.id)).toEqual(['mobile-first', 'mobile-second']);
  });
});
