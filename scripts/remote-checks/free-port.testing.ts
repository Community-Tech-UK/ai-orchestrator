import { randomInt } from 'node:crypto';
import { createServer } from 'node:net';

/**
 * Below the ports Linux (32768 up), macOS and Windows (49152 up) hand out when a program asks for any port. One taken that
 * way and released can go to another test in the same run before this one uses it. Also below fake-ollama.js's lock ports.
 * Ports are handed out from the lower half; each one's claim is the port `CLAIM_OFFSET` above it, in the upper half.
 */
const LOWEST = 10_000;
const CLAIM_OFFSET = 5_000;

/**
 * Ports in that range that Node's `fetch` refuses to connect to ("bad port", from the fetch standard's list), so a test
 * whose code reaches its port with `fetch` fails on them.
 */
const FETCH_REFUSES = new Set([10_080]);

/**
 * Takes `port`'s claim: listening on the port `CLAIM_OFFSET` above it until this process ends. Test files run in processes
 * of their own, side by side and in other runs on the same computer, and a test can choose a port well before anything
 * listens on it; a claim held by another process makes this one choose again. Taking it is one atomic step by the system,
 * which frees it however the holder ends, so nothing is left to clear.
 */
function claim(port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const holder = createServer(socket => socket.destroy());
    // Kept for the holder's whole life: an error once it is listening is then no crash (the promise has settled already).
    holder.on('error', (error: NodeJS.ErrnoException) => (error.code === 'EADDRINUSE' ? resolve(false) : reject(error)));
    holder.listen({ port: port + CLAIM_OFFSET, host: '127.0.0.1', exclusive: true }, () => {
      holder.unref();
      resolve(true);
    });
  });
}

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) => (error.code === 'EADDRINUSE' ? resolve(false) : reject(error)));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

/**
 * A loopback port nothing is using, for a test that needs the number before anything listens on it. No other call, in this
 * process or another, is given it while this process lives.
 */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = randomInt(LOWEST, LOWEST + CLAIM_OFFSET);
    if (FETCH_REFUSES.has(port)) continue;
    if (await claim(port) && await isFree(port)) return port;
  }
}
