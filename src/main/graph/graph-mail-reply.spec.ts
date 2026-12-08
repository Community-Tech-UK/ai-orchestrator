import { describe, expect, it } from 'vitest';
import { GraphClient } from './graph-client';
import type { GraphMailReplyInput } from './graph-mail-reply';

const BASE = 'https://graph.microsoft.com/v1.0/me/messages';
const QUOTED = '<html><head><meta charset="utf-8"></head><body dir="ltr" data-x="a>b"><hr><div>From: Sam &amp; co</div><div>Earlier message</div></body></html>';
const person = (address: string) => ({ emailAddress: { address } });

function replyDraft(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'reply/1', subject: 'RE: Planning', conversationId: 'conversation-1', isDraft: true,
    body: { contentType: 'html', content: QUOTED },
    toRecipients: [person('sender@example.test')], ccRecipients: [person('Kept@example.test')],
    ...over,
  };
}

function setup(draft = replyDraft(), patchStatus = 200) {
  const requests: { method?: string; url: string; body?: Record<string, unknown> }[] = [];
  const accounts: string[] = [];
  const client = new GraphClient({
    tokenProvider: { getAccessToken: async (accountKey) => { accounts.push(accountKey); return 'PLACEHOLDER_ACCESS'; } },
    fetch: async (url, init) => {
      requests.push({ method: init?.method, url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (init?.method === 'POST') return new Response(JSON.stringify(draft), { status: 201 });
      return patchStatus === 200
        ? new Response(JSON.stringify({ ...draft, ...requests.at(-1)?.body }), { status: 200 })
        : new Response(JSON.stringify({ error: { message: 'unavailable' } }), { status: patchStatus });
    },
  });
  const reply = (input: Partial<GraphMailReplyInput> = {}) =>
    client.createMailReply('account-b', 'message/1', { body: { contentType: 'text', content: 'Thanks' }, ...input });
  const patched = () => requests[1].body as { body: { contentType: string; content: string }; ccRecipients?: unknown };
  return { requests, accounts, reply, patched };
}

describe('GraphClient.createMailReply', () => {
  it.each([[undefined, 'createReply'], [false, 'createReply'], [true, 'createReplyAll']])(
    'with replyAll %s only creates a draft through %s for the named account, never sending it', async (replyAll, action) => {
      const test = setup();
      await expect(test.reply({ replyAll })).resolves.toMatchObject({ id: 'reply/1', conversationId: 'conversation-1' });
      expect(test.requests.map(({ method, url }) => [method, url])).toEqual([
        ['POST', `${BASE}/message%2F1/${action}`],
        ['PATCH', `${BASE}/reply%2F1`],
      ]);
      // createReply is sent no `comment` or `message`; /reply, /replyAll and /send would deliver at once.
      expect(test.requests[0].body).toBeUndefined();
      expect(test.requests.some(({ url }) => /\/(reply|replyAll|send)$/.test(url))).toBe(false);
      expect(test.accounts).toEqual(['account-b', 'account-b']);
    });

  it('escapes plain text, keeps its line breaks and link, and puts it above the quoted messages', async () => {
    const test = setup();
    await test.reply({ body: { contentType: 'text', content: 'Hi <Sam> & "co",\r\nIt\'s here:\nhttps://example.test/a?b=1&c=2\r\rBye' } });
    expect(test.patched()).toEqual({
      body: {
        contentType: 'html',
        content: QUOTED.replace('data-x="a>b">', 'data-x="a>b"><div>Hi &lt;Sam&gt; &amp; &quot;co&quot;,<br>It&#39;s here:<br>'
          + 'https://example.test/a?b=1&amp;c=2<br><br>Bye</div><br>'),
      },
    });
  });

  it('keeps HTML replies as HTML, and accepts a draft body without a body tag', async () => {
    const test = setup(replyDraft({ body: { contentType: 'HTML', content: '<div>Earlier</div>' } }));
    await test.reply({ body: { contentType: 'html', content: '<p>See <a href="https://example.test">this</a></p>' } });
    expect(test.patched().body.content)
      .toBe('<div><p>See <a href="https://example.test">this</a></p></div><br><div>Earlier</div>');
  });

  it('escapes a plain-text quoted part when the draft body is not HTML', async () => {
    const test = setup(replyDraft({ body: { contentType: 'text', content: 'From: <sam@example.test>\nEarlier' } }));
    await test.reply();
    expect(test.patched().body).toEqual({
      contentType: 'html', content: '<div>Thanks</div><br>From: &lt;sam@example.test&gt;<br>Earlier',
    });
  });

  it('adds extra Cc without losing anyone Graph put on the reply, or repeating them', async () => {
    const test = setup();
    await test.reply({ ccRecipients: [
      person('new@example.test'), person('kept@example.test'), person('SENDER@example.test'), person('New@example.test'),
    ] });
    expect(test.patched().ccRecipients).toEqual([person('Kept@example.test'), person('new@example.test')]);
    expect(test.requests[1].body).not.toHaveProperty('toRecipients');
  });

  it('leaves the recipients alone when no extra Cc is asked for', async () => {
    const test = setup();
    await test.reply({ ccRecipients: [] });
    expect(Object.keys(test.requests[1].body ?? {})).toEqual(['body']);
  });

  it('names the unfinished draft when it cannot be completed, and does not retry', async () => {
    const test = setup(replyDraft(), 503);
    await expect(test.reply()).rejects.toThrow(/don't send it.*messageId reply\/1.*graph_api_error:503/);
    expect(test.requests).toHaveLength(2);
  });

  it('never overwrites the draft body when the quoted messages were not returned', async () => {
    const test = setup(replyDraft({ body: undefined }));
    await expect(test.reply()).rejects.toThrow(/didn't return the reply draft's quoted messages/);
    expect(test.requests.map(({ method }) => method)).toEqual(['POST']);
  });
});
