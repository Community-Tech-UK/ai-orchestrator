'use strict';
/**
 * A stand-in for the local mail server, holding invented messages only, so a live-test copy can be checked for watching
 * email end to end. It reaches no mailbox, account or network. Run it through `dev-app.js shell --port <p>`:
 *
 *   node scripts/remote-checks/mail-stand-in.js install
 *     Points the copy's own `config/mcp-servers.json` at this file. Harness reads that at launch, so quit and reopen the
 *     copy afterwards (`dev-app.js reopen`). A later `dev-app.js start` sends the ordinary config again.
 *   node scripts/remote-checks/mail-stand-in.js deliver <mailbox> --from <address> --subject <text> [--reply-to <uid>] [--copies <n>]
 *     Puts an invented message in `first` or `second`, received now. Prints its number. Every address must end in
 *     `.example`, `.test` or `.invalid`, which belong to nobody.
 *   node scripts/remote-checks/mail-stand-in.js outage <mailbox> none|sign-in|folder|numbering
 *     Makes that mailbox refuse sign-in, lose its folder, or (once) number its messages afresh.
 *   node scripts/remote-checks/mail-stand-in.js status
 *     Counts only: messages, reads and pages asked for, per mailbox.
 *
 * Its messages live in `mail-stand-in/` in the copy's data folder, and every command refuses any other folder.
 */
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { PROFILE_MARKER, isOwnProfileMarker, isOwnedProfilePath } = require('./live-test-copy');

const MAILBOXES = ['first', 'second'];
const OUTAGES = ['none', 'sign-in', 'folder', 'numbering'];
const INVENTED_ADDRESS = /^[a-z0-9._+-]+@(?:[a-z0-9-]+\.)+(?:example|test|invalid)$/;
const PAGE_LIMIT = 50;

function stateFolder(data) {
  let marker = null;
  try { marker = JSON.parse(fs.readFileSync(path.join(data ?? '', PROFILE_MARKER), 'utf8')); } catch { /* refused below */ }
  if (!data || !isOwnedProfilePath(data) || !isOwnProfileMarker(marker, fs.realpathSync(data))) {
    throw new Error('Run this inside a live-test copy (dev-app.js shell); nothing was changed');
  }
  return path.join(fs.realpathSync(data), 'mail-stand-in');
}

function mailboxFile(folder, name) {
  if (!MAILBOXES.includes(name)) throw new Error(`The mailbox must be one of: ${MAILBOXES.join(', ')}`);
  return path.join(folder, `${name}.json`);
}

function readMailbox(folder, name) {
  const file = mailboxFile(folder, name);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { numbering: 1, outage: 'none', messages: [] };
}

function writeMailbox(folder, name, mailbox) {
  const file = mailboxFile(folder, name);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  // The server may be reading, so it must never see half a file.
  fs.writeFileSync(`${file}.next`, JSON.stringify(mailbox), { mode: 0o600 });
  fs.renameSync(`${file}.next`, file);
}

function deliver(folder, name, { from, subject, replyTo, copies = 1 }, now = Date.now()) {
  if (!INVENTED_ADDRESS.test(from ?? '')) throw new Error('--from must be an invented address ending in .example, .test or .invalid');
  if (!subject) throw new Error('--subject is needed');
  if (!Number.isInteger(copies) || copies < 1 || copies > 500) throw new Error('--copies must be 1 to 500');
  const mailbox = readMailbox(folder, name);
  const first = replyTo === undefined ? null : mailbox.messages.find((message) => message.uid === replyTo);
  if (first === undefined) throw new Error('--reply-to names no message in that mailbox');
  for (let index = 0; index < copies; index += 1) {
    const uid = mailbox.messages.length + 1;
    const messageId = `<${mailbox.numbering}.${uid}@${name}.example>`;
    mailbox.messages.push({
      uid, receivedAt: new Date(now).toISOString(), from: [from], to: [`${name}@mailbox.example`], cc: [], subject, messageId,
      conversationKey: first ? first.conversationKey : messageId, isDraft: false,
    });
  }
  writeMailbox(folder, name, mailbox);
  return mailbox.messages.length;
}

function setOutage(folder, name, outage) {
  if (!OUTAGES.includes(outage)) throw new Error(`The outage must be one of: ${OUTAGES.join(', ')}`);
  const mailbox = readMailbox(folder, name);
  if (outage === 'numbering') mailbox.numbering += 1;
  else mailbox.outage = outage;
  writeMailbox(folder, name, mailbox);
}

/** The answer the real mail server's `read_mailbox_page` gives, from the invented messages. */
function readPage(folder, { account, mailbox: folderName, position, since, limit = PAGE_LIMIT }) {
  const mailbox = readMailbox(folder, account);
  const answer = (outcome, rest = {}) => ({ mailPageVersion: 1, account, outcome, mailbox: folderName, ...rest });
  if (mailbox.outage === 'sign-in') return answer('sign-in-refused');
  if (mailbox.outage === 'folder' || String(folderName).toUpperCase() !== 'INBOX') return answer('folder-missing');
  const { numbering: uidValidity, messages } = mailbox;
  const last = messages.length;
  if (position && (position.uidValidity !== uidValidity || position.afterUid > last)) {
    return answer('position-invalid', { uidValidity, uidNext: last + 1 });
  }
  const from = Date.parse(since ?? '');
  const older = messages.findIndex((message) => Date.parse(message.receivedAt) >= from);
  const afterUid = position ? position.afterUid : older === -1 ? last : older;
  const throughUid = position?.throughUid ?? last;
  const toUid = Math.min(afterUid + limit, throughUid);
  const complete = toUid >= throughUid;
  return answer('page', {
    uidValidity, uidNext: last + 1, complete,
    covered: toUid > afterUid ? { fromUid: afterUid + 1, toUid } : null,
    next: { uidValidity, afterUid: Math.max(afterUid, toUid), ...(complete ? {} : { throughUid }) },
    messages: messages.slice(afterUid, toUid),
  });
}

function status(folder) {
  const reads = fs.existsSync(path.join(folder, 'reads.log')) ? fs.readFileSync(path.join(folder, 'reads.log'), 'utf8').split('\n') : [];
  return Object.fromEntries(MAILBOXES.map((name) => {
    const { messages, outage } = readMailbox(folder, name);
    return [name, { messages: messages.length, outage, reads: reads.filter((line) => line.endsWith(` ${name}`)).length }];
  }));
}

const TOOLS = [
  { name: 'list_accounts', description: 'Lists the invented mailboxes.', inputSchema: { type: 'object' } },
  { name: 'read_mailbox_page', description: 'Reads headers of the invented messages.', inputSchema: { type: 'object' } },
];

function answerCall(folder, { name, arguments: args = {} }) {
  if (name === 'list_accounts') return MAILBOXES.map((id) => ({ id, user: `${id}@mailbox.example` }));
  if (name !== 'read_mailbox_page') throw new Error(`Unknown tool: ${name}`);
  mailboxFile(folder, args.account);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  fs.appendFileSync(path.join(folder, 'reads.log'), `${new Date().toISOString()} ${args.account}\n`, { mode: 0o600 });
  return readPage(folder, args);
}

function serve(folder) {
  const send = (id, body) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...body })}\n`);
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    if (method === 'initialize') {
      send(id, { result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mail-stand-in', version: '1' } } });
    } else if (method === 'tools/list') send(id, { result: { tools: TOOLS } });
    else if (method === 'tools/call') {
      try { send(id, { result: { content: [{ type: 'text', text: JSON.stringify(answerCall(folder, params)) }] } }); }
      catch (error) { send(id, { result: { isError: true, content: [{ type: 'text', text: error.message }] } }); }
    } else if (method === 'ping') send(id, { result: {} });
    else send(id, { error: { code: -32601, message: 'Not supported' } });
  }).on('close', () => process.exit(0));
}

/** Changes the copy's own checkout and nothing else: remote-run.sh keeps that beside a file naming its data folder. */
function install(data, checkout = path.resolve(__dirname, '..', '..')) {
  let owner = null;
  try { owner = JSON.parse(fs.readFileSync(path.join(checkout, '..', 'livetest-owner.json'), 'utf8')); } catch { /* refused below */ }
  if (owner?.dataPath !== fs.realpathSync(data)) throw new Error('This checkout is not a live-test copy\'s own; nothing was changed');
  const imap = { command: process.execPath, args: [__filename, 'serve', fs.realpathSync(data)] };
  fs.writeFileSync(path.join(checkout, 'config', 'mcp-servers.json'), `${JSON.stringify({ mcpServers: { imap } }, null, 2)}\n`);
}

function option(args, name) {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
}

function main([command, ...args]) {
  const data = command === 'serve' ? args[0] : process.env.AIO_DEV_USER_DATA_PATH;
  const folder = stateFolder(data);
  const number = (name) => (option(args, name) === undefined ? undefined : Number(option(args, name)));
  switch (command) {
    case 'serve': return serve(folder);
    case 'install': install(data); return process.stdout.write('installed: quit and reopen the copy\n');
    case 'deliver':
      return process.stdout.write(`${deliver(folder, args[0], { from: option(args, 'from'), subject: option(args, 'subject'), replyTo: number('reply-to'), copies: number('copies') })}\n`);
    case 'outage': setOutage(folder, args[0], args[1]); return process.stdout.write('done\n');
    case 'status': return process.stdout.write(`${JSON.stringify(status(folder))}\n`);
    default: throw new Error('Use install, deliver, outage or status');
  }
}

module.exports = { deliver, install, setOutage, status, stateFolder };

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
