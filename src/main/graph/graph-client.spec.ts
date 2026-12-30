import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { GraphClient, type GraphClientOptions } from './graph-client';

const TEST_ACCOUNT_KEY = 'account-key';
const TEST_TOKEN = 'test-token';

describe('GraphClient', () => {
  it('bounds a real stalled HTTP response body and never retries an ambiguous send', async () => {
    let sends = 0;
    let signal: AbortSignal | null | undefined;
    const cleanupTimers: ReturnType<typeof setTimeout>[] = [];
    const server = createServer((_request, response) => {
      sends += 1;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"pending":');
      // Keep the deliberately failing pre-fix run bounded too.
      cleanupTimers.push(setTimeout(() => response.destroy(), 800));
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected local test server');
      const client = new GraphClient({
        tokenProvider: { getAccessToken: async () => TEST_TOKEN },
        baseUrl: `http://127.0.0.1:${address.port}`,
        requestTimeoutMs: 200,
        fetch: (url, init) => { signal = init?.signal; return fetch(url, init); },
      });
      await expect(client.sendMailDraft(TEST_ACCOUNT_KEY, 'draft-1')).rejects.toThrow();
      expect(sends).toBe(1);
      expect(signal?.aborted).toBe(true);
    } finally {
      for (const timer of cleanupTimers) clearTimeout(timer);
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); });
    }
  }, 5_000);

  it('rechecks request ownership after token acquisition before starting the Graph request', async () => {
    let active = true;
    let calls = 0;
    const client = new GraphClient({
      tokenProvider: { getAccessToken: async () => { active = false; return TEST_TOKEN; } },
      requestContext: { assertActive: () => { if (!active) throw new Error('request no longer active'); } },
      fetch: async () => { calls += 1; return jsonResponse({}); },
    });
    await expect(client.sendMailDraft(TEST_ACCOUNT_KEY, 'draft-1')).rejects.toThrow('request no longer active');
    expect(calls).toBe(0);
  });

  it('searches mail and reads folders, messages, drafts and sends in the selected account', async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const accounts: string[] = [];
    const client = new GraphClient({
      tokenProvider: { getAccessToken: async (accountKey) => { accounts.push(accountKey); return TEST_TOKEN; } },
      fetch: async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return init?.method === 'POST' && String(url).endsWith('/send')
          ? new Response(null, { status: 202 })
          : jsonResponse({ value: [{ id: 'message-1' }], id: 'message-1' });
      },
    });
    await client.searchMail('other-account', { search: 'subject:planning', folderId: 'inbox', top: 10 });
    await client.readMail('other-account', 'message/id');
    await client.listMailFolders('other-account');
    const message = { subject: 'Planning', body: { contentType: 'text', content: 'Agenda' }, toRecipients: [{ emailAddress: { address: 'recipient@example.test' } }] };
    await client.createMailDraft('other-account', message);
    await client.sendMailDraft('other-account', 'message/id');

    const searchUrl = new URL(requests[0].url);
    expect(searchUrl.pathname).toBe('/v1.0/me/mailFolders/inbox/messages');
    expect(searchUrl.searchParams.get('$search')).toBe('"subject:planning"');
    expect(searchUrl.searchParams.get('$top')).toBe('10');
    expect(requests.slice(1).map(({ url, init }) => [init.method, url])).toEqual([
      ['GET', 'https://graph.microsoft.com/v1.0/me/messages/message%2Fid'],
      ['GET', 'https://graph.microsoft.com/v1.0/me/mailFolders'],
      ['POST', 'https://graph.microsoft.com/v1.0/me/messages'],
      ['POST', 'https://graph.microsoft.com/v1.0/me/messages/message%2Fid/send'],
    ]);
    expect(JSON.parse(String(requests[3].init.body))).toEqual(message);
    expect(accounts).toEqual(Array(5).fill('other-account'));
  });

  it('never retries sending a draft after an ambiguous response', async () => {
    let attempts = 0;
    const client = createClient({ fetch: async () => { attempts += 1; return jsonResponse({ error: { message: 'unavailable' } }, 503); } });
    await expect(client.sendMailDraft(TEST_ACCOUNT_KEY, 'draft-1')).rejects.toThrow('graph_api_error:503');
    expect(attempts).toBe(1);
  });

  it('lists calendars with the delegated token and London timezone preference', async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const client = createClient({
      fetch: async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return jsonResponse({ value: [{ id: 'calendar-1', name: 'Work' }] });
      },
    });

    await expect(client.listCalendars(TEST_ACCOUNT_KEY)).resolves.toEqual([
      { id: 'calendar-1', name: 'Work' },
    ]);

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('https://graph.microsoft.com/v1.0/me/calendars');
    expect(requests[0].init).toMatchObject({ method: 'GET' });
    expect(requests[0].init.headers).toMatchObject({
      accept: 'application/json',
      authorization: `Bearer ${TEST_TOKEN}`,
      prefer: 'outlook.timezone="Europe/London"',
    });
  });

  it('lists every calendar page from same-origin Graph next links', async () => {
    let attempts = 0;
    const client = createClient({
      fetch: async () => {
        attempts += 1;
        return attempts === 1
          ? jsonResponse({
            value: [{ id: 'calendar-1' }],
            '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendars?$skiptoken=next',
          })
          : jsonResponse({ value: [{ id: 'calendar-2' }] });
      },
    });

    await expect(client.listCalendars(TEST_ACCOUNT_KEY)).resolves.toEqual([
      { id: 'calendar-1' },
      { id: 'calendar-2' },
    ]);
    expect(attempts).toBe(2);
  });

  it('lists every calendar-view page using the Graph next link and requested window options', async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const client = createClient({
      fetch: async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        if (requests.length === 1) {
          return jsonResponse({
            value: [{ id: 'event-1' }],
            '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendars/calendar-1/calendarView?$skiptoken=next',
          });
        }
        return jsonResponse({ value: [{ id: 'event-2' }] });
      },
    });

    await expect(client.listEvents(TEST_ACCOUNT_KEY, {
      calendarId: 'calendar-1',
      start: '2026-07-01T00:00:00Z',
      end: '2026-08-01T00:00:00Z',
      top: 25,
      filter: "contains(subject,'Spark')",
      search: "James's return",
    } as never)).resolves.toEqual([{ id: 'event-1' }, { id: 'event-2' }]);

    const firstUrl = new URL(requests[0].url);
    expect(firstUrl.pathname).toBe('/v1.0/me/calendars/calendar-1/calendarView');
    expect(firstUrl.searchParams.get('startDateTime')).toBe('2026-07-01T00:00:00Z');
    expect(firstUrl.searchParams.get('endDateTime')).toBe('2026-08-01T00:00:00Z');
    expect(firstUrl.searchParams.get('$top')).toBe('25');
    expect(firstUrl.searchParams.get('$filter')).toBe(
      "(contains(subject,'Spark')) and contains(subject,'James''s return')",
    );
    expect(requests[1].url).toBe('https://graph.microsoft.com/v1.0/me/calendars/calendar-1/calendarView?$skiptoken=next');
    expect(requests.every((request) =>
      (request.init.headers as Record<string, string>)['authorization'] === `Bearer ${TEST_TOKEN}`,
    )).toBe(true);
  });

  it('gets, creates, updates, and deletes events on the selected calendar', async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const recurrence = {
      pattern: { type: 'absoluteMonthly', interval: 1, dayOfMonth: 15 },
      range: { type: 'noEnd', startDate: '2026-07-15' },
    };
    const event = {
      subject: 'Spark MI reminder',
      start: { dateTime: '2026-07-15T09:00:00', timeZone: 'Europe/London' },
      end: { dateTime: '2026-07-15T09:30:00', timeZone: 'Europe/London' },
      recurrence,
    };
    const client = createClient({
      fetch: async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        if (init?.method === 'DELETE') return new Response(null, { status: 204 });
        return jsonResponse({ id: 'event-1', ...event });
      },
    });

    await expect(client.getEvent(TEST_ACCOUNT_KEY, 'event-1', { calendarId: 'calendar-1' }))
      .resolves.toMatchObject({ id: 'event-1' });
    await expect(client.createEvent(TEST_ACCOUNT_KEY, event, { calendarId: 'calendar-1' }))
      .resolves.toMatchObject({ recurrence });
    await expect(client.updateEvent(TEST_ACCOUNT_KEY, 'event-1', { recurrence }, { calendarId: 'calendar-1' }))
      .resolves.toMatchObject({ recurrence });
    await expect(client.deleteEvent(TEST_ACCOUNT_KEY, 'event-1', { calendarId: 'calendar-1' }))
      .resolves.toBeUndefined();

    expect(requests.map((request) => [request.init.method, request.url])).toEqual([
      ['GET', 'https://graph.microsoft.com/v1.0/me/calendars/calendar-1/events/event-1'],
      ['POST', 'https://graph.microsoft.com/v1.0/me/calendars/calendar-1/events'],
      ['PATCH', 'https://graph.microsoft.com/v1.0/me/calendars/calendar-1/events/event-1'],
      ['DELETE', 'https://graph.microsoft.com/v1.0/me/calendars/calendar-1/events/event-1'],
    ]);
    expect(JSON.parse(String(requests[1].init.body))).toEqual({
      ...event,
      transactionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(requests[2].init.body).toBe(JSON.stringify({ recurrence }));
    expect(requests.slice(1, 3).every((request) =>
      (request.init.headers as Record<string, string>)['content-type'] === 'application/json',
    )).toBe(true);
  });

  it('deletes a mail draft by moving it to Deleted Items for the named account, never DELETE or permanentDelete', async () => {
    const requests: { url: string; method?: string; body?: unknown }[] = [];
    const tokens: string[] = [];
    const client = new GraphClient({
      tokenProvider: { getAccessToken: async (accountKey: string) => { tokens.push(accountKey); return 'PLACEHOLDER_ACCESS'; } },
      fetch: async (url, init) => {
        requests.push({ url: String(url), method: init?.method, body: init?.body });
        return new Response(JSON.stringify({ id: 'moved-1' }), { status: 201, headers: { 'content-type': 'application/json' } });
      },
    });
    await expect(client.deleteMailDraft('account-b', 'draft/1')).resolves.toBeUndefined();
    expect(requests).toEqual([{
      url: 'https://graph.microsoft.com/v1.0/me/messages/draft%2F1/move',
      method: 'POST',
      body: JSON.stringify({ destinationId: 'deleteditems' }),
    }]);
    expect(tokens).toEqual(['account-b']);
  });

  describe('mail attachments', () => {
    const MAX = 1_000;
    const fileMetadata = { '@odata.type': '#microsoft.graph.fileAttachment', id: 'attachment/1', name: 'targets.xlsx', contentType: 'application/vnd.ms-excel', size: 5, isInline: false };

    function attachmentClient(respond: (url: URL) => Response) {
      const requests: { url: URL; accept?: string }[] = [];
      const accounts: string[] = [];
      const client = new GraphClient({
        tokenProvider: { getAccessToken: async (accountKey) => { accounts.push(accountKey); return TEST_TOKEN; } },
        fetch: async (url, init) => {
          const parsed = new URL(String(url));
          requests.push({ url: parsed, accept: (init?.headers as Record<string, string> | undefined)?.['accept'] });
          return respond(parsed);
        },
      });
      return { client, requests, accounts };
    }

    it('lists attachment metadata for the named account without asking for contents', async () => {
      const { client, requests, accounts } = attachmentClient(() => jsonResponse({ value: [
        { ...fileMetadata, contentBytes: 'c2hvdWxkLW5vdC1sZWFr' },
        { '@odata.type': '#microsoft.graph.itemAttachment', id: 'item-1', name: 'Fwd: notes', contentType: 'message/rfc822', size: 900, isInline: false },
        { '@odata.type': '#microsoft.graph.referenceAttachment', id: 'ref-1', name: 'Plan', size: 10, isInline: true },
        // Some of Microsoft's documentation shows the type without its leading "#".
        { '@odata.type': 'microsoft.graph.fileAttachment', id: 'file-2', name: 'notes.txt', contentType: 'text/plain', size: 3, isInline: false },
      ] }));
      const attachments = await client.listMailAttachments('account-b', 'message/1');
      expect(requests[0].url.pathname).toBe('/v1.0/me/messages/message%2F1/attachments');
      expect(requests[0].url.searchParams.get('$select')).toBe('id,name,contentType,size,isInline');
      expect(accounts).toEqual(['account-b']);
      expect(attachments).toEqual([
        { id: 'attachment/1', name: 'targets.xlsx', contentType: 'application/vnd.ms-excel', size: 5, isInline: false, kind: 'file' },
        { id: 'item-1', name: 'Fwd: notes', contentType: 'message/rfc822', size: 900, isInline: false, kind: 'item' },
        { id: 'ref-1', name: 'Plan', contentType: 'application/octet-stream', size: 10, isInline: true, kind: 'reference' },
        { id: 'file-2', name: 'notes.txt', contentType: 'text/plain', size: 3, isInline: false, kind: 'file' },
      ]);
      expect(JSON.stringify(attachments)).not.toContain('c2hvdWxkLW5vdC1sZWFr');
    });

    it('checks the attachment kind and size, then downloads the raw file through $value', async () => {
      const { client, requests, accounts } = attachmentClient((url) => url.pathname.endsWith('/$value')
        ? new Response(new Uint8Array([1, 2, 3, 4, 5]), { status: 200, headers: { 'content-type': 'application/octet-stream' } })
        : jsonResponse(fileMetadata));
      const file = await client.getMailAttachment('account-b', 'message/1', 'attachment/1', MAX);
      expect(file).toEqual({ name: 'targets.xlsx', contentType: 'application/vnd.ms-excel', bytes: Buffer.from([1, 2, 3, 4, 5]) });
      expect(requests.map(({ url }) => url.pathname)).toEqual([
        '/v1.0/me/messages/message%2F1/attachments/attachment%2F1',
        '/v1.0/me/messages/message%2F1/attachments/attachment%2F1/$value',
      ]);
      expect(requests[0].url.searchParams.get('$select')).toBe('id,name,contentType,size,isInline');
      expect(requests[1].accept).toBe('*/*');
      expect(accounts).toEqual(['account-b', 'account-b']);
    });

    it.each([
      ['#microsoft.graph.itemAttachment', /attached email, calendar item or contact/],
      ['#microsoft.graph.referenceAttachment', /link to a file stored online/],
      [undefined, /didn't say what kind of attachment/],
    ])('refuses a %s attachment before downloading anything', async (type, message) => {
      const { client, requests } = attachmentClient(() => jsonResponse({ ...fileMetadata, '@odata.type': type }));
      await expect(client.getMailAttachment(TEST_ACCOUNT_KEY, 'message-1', 'attachment-1', MAX)).rejects.toThrow(message);
      expect(requests).toHaveLength(1);
    });

    it('refuses an attachment whose listed size is over the limit without downloading it', async () => {
      const { client, requests } = attachmentClient(() => jsonResponse({ ...fileMetadata, size: MAX + 1 }));
      await expect(client.getMailAttachment(TEST_ACCOUNT_KEY, 'message-1', 'attachment-1', MAX)).rejects.toThrow(/larger than/);
      expect(requests).toHaveLength(1);
    });

    it('stops reading a download as soon as it passes the limit, whatever the listed size said', async () => {
      let chunksServed = 0;
      const endless = new ReadableStream<Uint8Array>({
        pull(controller) { chunksServed += 1; controller.enqueue(new Uint8Array(400)); },
      });
      const { client } = attachmentClient((url) => url.pathname.endsWith('/$value')
        ? new Response(endless, { status: 200 })
        : jsonResponse(fileMetadata));
      await expect(client.getMailAttachment(TEST_ACCOUNT_KEY, 'message-1', 'attachment-1', MAX)).rejects.toThrow(/larger than/);
      expect(chunksServed).toBeLessThanOrEqual(4);
    });

    it('refuses a download whose declared length is over the limit before reading it', async () => {
      const { client } = attachmentClient((url) => url.pathname.endsWith('/$value')
        ? new Response('x', { status: 200, headers: { 'content-length': String(MAX + 1) } })
        : jsonResponse(fileMetadata));
      await expect(client.getMailAttachment(TEST_ACCOUNT_KEY, 'message-1', 'attachment-1', MAX)).rejects.toThrow(/larger than/);
    });

    it('reports a Graph error from the download with the token redacted', async () => {
      const { client } = attachmentClient((url) => url.pathname.endsWith('/$value')
        ? jsonResponse({ error: { message: `denied for ${TEST_TOKEN}` } }, 404)
        : jsonResponse(fileMetadata));
      await expect(client.getMailAttachment(TEST_ACCOUNT_KEY, 'message-1', 'attachment-1', MAX))
        .rejects.toThrow(new Error('graph_api_error:404:denied for [REDACTED]'));
    });
  });

  it('retries a 429 after its Retry-After delay', async () => {
    const delays: number[] = [];
    let attempts = 0;
    const client = createClient({
      sleep: async (milliseconds) => { delays.push(milliseconds); },
      fetch: async () => {
        attempts += 1;
        return attempts === 1
          ? jsonResponse({ error: { message: 'rate limited' } }, 429, { 'retry-after': '2' })
          : jsonResponse({ value: [{ id: 'calendar-1' }] });
      },
    });

    await expect(client.listCalendars(TEST_ACCOUNT_KEY)).resolves.toEqual([{ id: 'calendar-1' }]);
    expect(attempts).toBe(2);
    expect(delays).toEqual([2_000]);
  });

  it('never retries a mutation after an ambiguous Graph failure', async () => {
    let attempts = 0;
    const client = createClient({
      fetch: async () => {
        attempts += 1;
        return attempts === 1
          ? jsonResponse({ error: { message: 'service unavailable' } }, 503)
          : jsonResponse({ id: 'duplicate-event' });
      },
    });

    await expect(client.createEvent(TEST_ACCOUNT_KEY, {
      subject: 'One approval, one send',
    })).rejects.toThrow('graph_api_error:503');
    expect(attempts).toBe(1);
  });

  it('refuses pagination links outside the configured Graph origin', async () => {
    let attempts = 0;
    const client = createClient({
      fetch: async () => {
        attempts += 1;
        if (attempts > 1) {
          throw new Error('delegated token would leave the configured Graph origin');
        }
        return jsonResponse({
          value: [{ id: 'event-1' }],
          '@odata.nextLink': 'https://untrusted.example.test/steal',
        });
      },
    });

    await expect(client.listEvents(TEST_ACCOUNT_KEY, {
      start: '2026-07-01T00:00:00Z',
      end: '2026-08-01T00:00:00Z',
    })).rejects.toThrow('graph_api_error:invalid_url_origin');
    expect(attempts).toBe(1);
  });

  it('retries a 503 after an HTTP-date Retry-After delay', async () => {
    const delays: number[] = [];
    let attempts = 0;
    const now = Date.parse('2026-07-23T12:00:00Z');
    const client = createClient({
      now: () => now,
      sleep: async (milliseconds) => { delays.push(milliseconds); },
      fetch: async () => {
        attempts += 1;
        return attempts === 1
          ? jsonResponse({ error: { message: 'service unavailable' } }, 503, {
            'retry-after': 'Thu, 23 Jul 2026 12:00:03 GMT',
          })
          : jsonResponse({ value: [{ id: 'calendar-1' }] });
      },
    });

    await expect(client.listCalendars(TEST_ACCOUNT_KEY)).resolves.toEqual([{ id: 'calendar-1' }]);
    expect(attempts).toBe(2);
    expect(delays).toEqual([3_000]);
  });

  it('redacts delegated tokens from Graph API errors', async () => {
    const client = createClient({
      fetch: async () => jsonResponse({
        error: { message: `request denied for ${TEST_TOKEN}` },
      }, 403),
    });

    await expect(client.listCalendars(TEST_ACCOUNT_KEY)).rejects.toThrow('graph_api_error:403');
    await expect(client.listCalendars(TEST_ACCOUNT_KEY)).rejects.not.toThrow(TEST_TOKEN);
  });

  describe('watching a mail folder', () => {
    const BASE = 'https://graph.microsoft.com/v1.0';
    const delta = (folder = 'folder-1', query = '$skiptoken=next') => `${BASE}/me/mailFolders('${folder}')/messages/delta?${query}`;
    const reading = (respond: (url: URL, init: RequestInit) => Response) => {
      const calls: { url: URL; init: RequestInit }[] = [];
      const client = createClient({ fetch: async (url, init) => { calls.push({ url: new URL(String(url)), init: init! }); return respond(new URL(String(url)), init!); } });
      return { client, calls };
    };

    it('asks for headers only, with ids that survive a move, and never for a body', async () => {
      const { client, calls } = reading(() => jsonResponse({ value: [{ id: 'm1' }], '@odata.deltaLink': delta('folder-1', '$deltatoken=here') }));
      const page = await client.readMailDelta(TEST_ACCOUNT_KEY, 'folder-1', { since: Date.UTC(2027, 0, 11) });
      expect(page).toEqual({ rows: [{ id: 'm1' }], deltaLink: delta('folder-1', '$deltatoken=here') });
      const [{ url, init }] = calls;
      expect(init.method ?? 'GET').toBe('GET');
      expect(url.searchParams.get('$filter')).toBe('receivedDateTime ge 2027-01-11T00:00:00.000Z');
      expect(url.searchParams.get('$select')).not.toMatch(/body|preview/i);
      expect(new Headers(init.headers).get('prefer')).toContain('IdType="ImmutableId"');
    });

    it('follows a saved place exactly, and only when it belongs to this folder on Microsoft\'s own address', async () => {
      const { client, calls } = reading(() => jsonResponse({ value: [], '@odata.nextLink': delta() }));
      await client.readMailDelta(TEST_ACCOUNT_KEY, 'folder-1', { link: delta() });
      expect(calls[0].url.toString()).toBe(new URL(delta()).toString());
      for (const link of [delta('folder-2'), delta().replace('graph.microsoft.com', 'graph.example.test'), `${BASE}/me/messages/delta?$skiptoken=next`, `${BASE}/me/mailFolders('folder-1')/messages`, 'not a link']) {
        await expect(client.readMailDelta(TEST_ACCOUNT_KEY, 'folder-1', { link })).rejects.toThrow('invalid_delta_link');
      }
      expect(calls).toHaveLength(1);
    });

    it('refuses an answer whose own next link leaves the folder, or one with no place to continue from', async () => {
      for (const body of [{ value: [], '@odata.nextLink': delta('folder-2') }, { value: [] }, { value: [], '@odata.nextLink': delta(), '@odata.deltaLink': delta() }, { '@odata.deltaLink': delta() }]) {
        await expect(reading(() => jsonResponse(body)).client.readMailDelta(TEST_ACCOUNT_KEY, 'folder-1', { since: 0 })).rejects.toThrow('graph_api_error');
      }
    });

    it('reports a refusal once, with how long to wait and none of Microsoft\'s wording', async () => {
      const { client, calls } = reading(() => jsonResponse({ error: { code: 'TooManyRequests', message: 'me@dingley.test is busy' } }, 429, { 'retry-after': '120' }));
      const refusal = await client.readMailDelta(TEST_ACCOUNT_KEY, 'folder-1', { since: 0 }).catch((error: unknown) => error);
      expect(refusal).toMatchObject({ status: 429, code: 'TooManyRequests', retryAfterMs: 120_000 });
      expect(String(refusal)).not.toContain('dingley');
      expect(calls).toHaveLength(1);
    });

    it('finds a folder\'s lasting id and reads one message\'s headers without its body', async () => {
      const { client, calls } = reading((url) => jsonResponse({ id: url.pathname.includes('mailFolders') ? 'folder-1' : 'm1' }));
      expect(await client.mailFolderId(TEST_ACCOUNT_KEY, 'inbox')).toBe('folder-1');
      expect(await client.readMailHeaders(TEST_ACCOUNT_KEY, 'm1')).toEqual({ id: 'm1' });
      expect(calls.every(({ url, init }) => (init.method ?? 'GET') === 'GET' && !/body|preview/i.test(url.search))).toBe(true);
    });
  });
});

function createClient(options: Omit<GraphClientOptions, 'tokenProvider'>) {
  return new GraphClient({
    tokenProvider: { getAccessToken: async () => TEST_TOKEN },
    ...options,
  });
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}
