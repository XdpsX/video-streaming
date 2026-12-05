import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claimUploadCompletion, renewUploadCompletion, type Database } from '../src/index.js';

const unusedDatabase = {} as Database;

test('completion ownership leases stay within the supported one-to-300-second range', async () => {
  for (const leaseSeconds of [0, -1, 1.5, 301]) {
    await assert.rejects(claimUploadCompletion(unusedDatabase, 'session-id', leaseSeconds), TypeError);
    await assert.rejects(renewUploadCompletion(unusedDatabase, 'session-id', 'owner-token', leaseSeconds), TypeError);
  }
});
