import { createUploadCompletionService } from './completion.js';
import { expireUploadSession } from './expiration.js';
import { initializeUploadSession } from './initialization.js';
import type { UploadRecoveryCandidate, UploadRecoveryDependencies } from './contracts.js';
import { UPLOAD_POLICY, UPLOAD_RECOVERY_KIND, UPLOAD_SESSION_STATE } from './constants.js';

function candidateKind(candidate: UploadRecoveryCandidate) {
  if (candidate.kind) return candidate.kind;
  if (candidate.state === UPLOAD_SESSION_STATE.UPLOADING || candidate.state === UPLOAD_SESSION_STATE.EXPIRING || candidate.state === UPLOAD_SESSION_STATE.EXPIRED) return UPLOAD_RECOVERY_KIND.EXPIRE;
  return candidate.state === UPLOAD_SESSION_STATE.CREATING ? UPLOAD_RECOVERY_KIND.INITIALIZE : UPLOAD_RECOVERY_KIND.COMPLETE;
}

export function createUploadRecoveryService(dependencies: UploadRecoveryDependencies) {
  const { repository, storage } = dependencies;
  const completion = createUploadCompletionService({ repository, storage });

  return {
    async reconcileBatch({ signal, batchSize = UPLOAD_POLICY.RECOVERY_BATCH_SIZE }: { signal: AbortSignal; batchSize?: number }): Promise<void> {
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > UPLOAD_POLICY.RECOVERY_BATCH_SIZE) {
        throw new TypeError(`Recovery batch size must be between 1 and ${UPLOAD_POLICY.RECOVERY_BATCH_SIZE}.`);
      }
      const candidates = await repository.listRecoveryCandidates(batchSize);
      const failures: Error[] = [];

      for (const candidate of candidates) {
        if (signal.aborted) throw signal.reason ?? new Error('Upload recovery was canceled.');
        try {
          const kind = candidateKind(candidate);
          if (kind === UPLOAD_RECOVERY_KIND.INITIALIZE) {
            await initializeUploadSession(repository, storage, candidate.sessionId, signal);
          } else if (kind === UPLOAD_RECOVERY_KIND.COMPLETE) {
            await completion.reconcile(candidate.sessionId, signal);
          } else {
            await expireUploadSession(repository, storage, candidate.sessionId, signal);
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
