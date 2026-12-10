import { createUploadCompletionService } from './completion.js';
import { initializeUploadSession } from './initialization.js';
import type { UploadRecoveryDependencies } from './contracts.js';

const DEFAULT_BATCH_SIZE = 5;

export function createUploadRecoveryService(dependencies: UploadRecoveryDependencies) {
  const { repository, storage } = dependencies;
  const completion = createUploadCompletionService({ repository, storage });

  return {
    async reconcileBatch({ signal, batchSize = DEFAULT_BATCH_SIZE }: { signal: AbortSignal; batchSize?: number }): Promise<void> {
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > DEFAULT_BATCH_SIZE) {
        throw new TypeError(`Recovery batch size must be between 1 and ${DEFAULT_BATCH_SIZE}.`);
      }
      const candidates = await repository.listRecoveryCandidates(batchSize);
      const failures: Error[] = [];

      for (const candidate of candidates) {
        if (signal.aborted) throw signal.reason ?? new Error('Upload recovery was canceled.');
        try {
          if (candidate.state === 'CREATING') {
            await initializeUploadSession(repository, storage, candidate.sessionId, signal);
          } else {
            await completion.reconcile(candidate.sessionId, signal);
          }
        } catch (cause) {
          if (signal.aborted) throw signal.reason ?? cause;
          failures.push(new Error(`Could not recover upload session ${candidate.sessionId}.`, { cause }));
        }
      }

      if (failures.length) throw new AggregateError(failures, 'One or more upload sessions could not be recovered.');
    },
  };
}
