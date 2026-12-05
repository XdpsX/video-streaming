import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completionOutcome } from '../src/upload/completion-outcome.js';

test('a completion response that observes COMPLETING stays retryable and pending', () => {
  assert.deepEqual(completionOutcome('COMPLETING'), {
    canComplete: true,
    message: 'Completion is still pending. Retry completion to continue reconciliation.',
  });
});

test('a completion response that observes UPLOADING directs the user to repair or resume parts', () => {
  assert.deepEqual(completionOutcome('UPLOADING'), {
    canComplete: false,
    message: 'Upload returned to the parts stage. Resume the same file to verify and repair parts before completing.',
  });
});

test('terminal completion states disable retries and show the corresponding outcome', () => {
  assert.deepEqual(completionOutcome('FAILED'), {
    canComplete: false,
    message: 'Upload failed during source verification. Start a new upload.',
  });
  assert.deepEqual(completionOutcome('EXPIRED'), {
    canComplete: false,
    message: 'Upload session expired. Start a new upload.',
  });
});
