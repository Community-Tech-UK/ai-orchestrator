import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

const picks = vi.hoisted(() => [] as number[]);
vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof import('node:crypto')>();
  return { ...actual, randomInt: (min: number, max: number) => picks.shift() ?? actual.randomInt(min, max) };
});

const { freePort } = await import('./free-port.testing');

/** Another process, as a test file running beside this one is: it listens on `port`, then reports. */
const children: ChildProcess[] = [];
function listenElsewhere(port: number): Promise<string> {
  const child = spawn(process.execPath, ['-e', `const server = require('net').createServer();
    server.on('error', error => console.log(error.code));
    server.listen(${port}, '127.0.0.1', () => console.log('listening'));`]);
  children.push(child);
  return new Promise(resolve => child.stdout!.once('data', data => resolve(String(data).trim())));
}

/** A port in freePort's range that another process now holds, `offset` above it: 5000 for its claim, 0 for the port itself. */
async function heldElsewhere(offset: number): Promise<number> {
  for (;;) {
    const port = 10_000 + Math.floor(Math.random() * 5_000);
    if (await listenElsewhere(port + offset) === 'listening') return port;
  }
}

afterEach(() => {
  for (const child of children.splice(0)) child.kill();
  picks.length = 0;
});

describe('freePort', () => {
  it('holds a claim on each port it gives while this process lives, so another process is never given the same one', async () => {
    const port = await freePort();
    expect(port).toBeGreaterThanOrEqual(10_000);
    expect(port).toBeLessThan(15_000);
    expect(await listenElsewhere(port + 5_000)).toBe('EADDRINUSE');
    // The port itself stays free for the test that asked for it.
    expect(await listenElsewhere(port)).toBe('listening');
  });

  it('chooses again when another process holds a port\'s claim, or the port itself, or this process gave it already', async () => {
    const given = await freePort();
    const claimed = await heldElsewhere(5_000);
    const taken = await heldElsewhere(0);
    picks.push(claimed, taken, given);
    const chosen = await freePort();
    expect([claimed, taken, given]).not.toContain(chosen);
    expect(picks).toEqual([]);
  });

  it('never gives a port that fetch refuses to connect to', async () => {
    await expect(fetch('http://127.0.0.1:10080/')).rejects.toMatchObject({ cause: { message: 'bad port' } });
    picks.push(10_080);
    expect(await freePort()).not.toBe(10_080);
    expect(picks).toEqual([]);
  });
});
