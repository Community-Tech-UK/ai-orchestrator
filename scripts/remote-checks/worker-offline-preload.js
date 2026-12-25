'use strict';
/**
 * Preloaded into a disposable worker (`node --require`, see disposable-worker.js --claude-stand-in), so a live test can cut
 * that one worker's internet and leave the computer's network alone. While the file named by AIO_OFFLINE_FILE exists, every
 * lookup through Node's DNS client fails, which is what the worker's own internet check asks
 * (src/worker-agent/queue-jobs/queue-internet.ts). The worker's link to its copy does not use that client.
 */
const fs = require('node:fs');
const { Resolver } = require('node:dns/promises');

const offlineFile = process.env.AIO_OFFLINE_FILE;
if (!offlineFile) throw new Error('worker-offline-preload needs AIO_OFFLINE_FILE, the file whose presence cuts the internet');
const resolve = Resolver.prototype.resolve;
Resolver.prototype.resolve = function (...args) {
  if (!fs.existsSync(offlineFile)) return resolve.apply(this, args);
  return Promise.reject(Object.assign(new Error('cut for a live check'), { code: 'ECONNREFUSED' }));
};
