import { randomInt } from 'node:crypto';
import { createServer } from 'node:net';

/**
 * Below the ports Linux (32768 up), macOS and Windows (49152 up) hand out when a program asks for any port. One taken that
 * way and released can go to another test in the same run before this one uses it. Also below fake-ollama.js's lock ports.
 */
const LOWEST = 10_000;
const HIGHEST = 19_999;
const given = new Set<number>();

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) => (error.code === 'EADDRINUSE' ? resolve(false) : reject(error)));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

/** A loopback port nothing is using, for a test that needs the number before anything listens on it. */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = randomInt(LOWEST, HIGHEST + 1);
    if (given.has(port)) continue;
    given.add(port);
    if (await isFree(port)) return port;
  }
}
