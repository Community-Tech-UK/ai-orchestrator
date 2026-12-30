import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createImapMailSource } from '../../src/main/mail-watch/imap-mail-source';
import type { MailFolderScope } from '../../src/shared/types/mail-watch.types';

vi.mock('../../src/main/logging/logger', () => ({ getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

const require = createRequire(import.meta.url);
const standIn = require('./mail-stand-in.js') as {
  deliver(folder: string, mailbox: string, message: { from?: string; subject?: string; replyTo?: number; copies?: number }): number;
  install(data: string, checkout?: string): void;
  setOutage(folder: string, mailbox: string, outage: string): void;
  status(folder: string): Record<string, { messages: number; reads: number }>;
  stateFolder(data: string | undefined): string;
};
const SCRIPT = join(__dirname, 'mail-stand-in.js');
const signal = new AbortController().signal;
let data: string;
let folder: string;
let reader: ReturnType<typeof createImapMailSource>;

beforeEach(() => {
  data = realpathSync(mkdtempSync('/tmp/aio-lt-mail-stand-in-'));
  writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: data }));
  folder = standIn.stateFolder(data);
  reader = createImapMailSource({ server: { command: process.execPath, args: [SCRIPT, 'serve', data] }, assertGranted: () => undefined });
});
afterEach(() => { reader.dispose(); rmSync(data, { recursive: true, force: true }); });

const inbox = (accountKey: string): MailFolderScope => ({ accountKey, folderId: 'INBOX' }) as MailFolderScope;

describe('the invented mail server for live-test copies', () => {
  it('gives the real reader every message once, page by page, and only from the mailbox asked for', async () => {
    expect((await reader.accounts()).map(({ id }) => id)).toEqual(['first', 'second']);
    const start = await reader.source.readPage(inbox('first'), { since: Date.now() - 60_000 }, signal);
    expect(start).toMatchObject({ rows: [], complete: true });

    standIn.deliver(folder, 'first', { from: 'build@ci.example', subject: 'Build LT-0001 succeeded', copies: 60 });
    standIn.deliver(folder, 'second', { from: 'build@ci.example', subject: 'Another mailbox' });
    const one = await reader.source.readPage(inbox('first'), start.next, signal);
    const two = await reader.source.readPage(inbox('first'), one.next, signal);
    expect([one.complete, two.complete]).toEqual([false, true]);
    expect(new Set([...one.rows, ...two.rows].map((row) => row.key)).size).toBe(60);
    expect(await reader.source.readPage(inbox('first'), two.next, signal)).toMatchObject({ rows: [], complete: true });
    expect(standIn.status(folder)).toMatchObject({ first: { messages: 60, reads: 4 }, second: { messages: 1, reads: 0 } });
  });

  it('keeps a reply in its first message’s conversation', async () => {
    const first = standIn.deliver(folder, 'first', { from: 'person@customer.example', subject: 'Help' });
    standIn.deliver(folder, 'first', { from: 'person@customer.example', subject: 'Re: Help', replyTo: first });
    const { rows } = await reader.source.readPage(inbox('first'), { since: Date.now() - 60_000 }, signal);
    expect(rows).toHaveLength(2);
    expect(rows[1].conversationId).toBe(rows[0].conversationId);
  });

  it.each([['sign-in', 'permission-lost'], ['folder', 'folder-missing'], ['numbering', 'position-lost']])('plays a %s fault as the real server reports it', async (outage, kind) => {
    const { next } = await reader.source.readPage(inbox('first'), { since: Date.now() }, signal);
    standIn.setOutage(folder, 'first', outage);
    await expect(reader.source.readPage(inbox('first'), next, signal)).rejects.toMatchObject({ kind });
  });

  it('takes only invented senders, and works only in a live-test copy', () => {
    expect(() => standIn.deliver(folder, 'first', { from: 'someone@gmail.com', subject: 'Hello' })).toThrow('invented address');
    expect(() => standIn.stateFolder(undefined)).toThrow('live-test copy');
    rmSync(join(data, '.aio-livetest-profile.json'));
    expect(() => standIn.stateFolder(data)).toThrow('live-test copy');
  });

  it('changes the mail server setting of the copy’s own checkout, never of a project', () => {
    const checkout = join(data, 'copy', 'repo');
    mkdirSync(join(checkout, 'config'), { recursive: true });
    const config = join(checkout, 'config', 'mcp-servers.json');
    writeFileSync(config, 'untouched');
    expect(() => standIn.install(data, checkout)).toThrow('nothing was changed');
    expect(() => standIn.install(data)).toThrow('nothing was changed');
    expect(readFileSync(config, 'utf8')).toBe('untouched');

    writeFileSync(join(checkout, '..', 'livetest-owner.json'), JSON.stringify({ dataPath: data }));
    standIn.install(data, checkout);
    expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ mcpServers: { imap: { command: process.execPath, args: [SCRIPT, 'serve', data] } } });
  });
});
