import type { UploadRecoveryCandidate } from '@video-streaming/core';
import type { Database } from './index.js';

export async function listUploadRecoveryCandidates(database: Database, limit: number): Promise<UploadRecoveryCandidate[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 5) {
    throw new TypeError('Upload recovery candidate limit must be between 1 and 5.');
  }
  return database('upload_sessions')
    .select('id as sessionId', 'state')
    .whereIn('state', ['CREATING', 'COMPLETING'])
    .where((query) => query.whereNull('operation_lease_until').orWhereRaw('operation_lease_until <= clock_timestamp()'))
    .andWhere((query) => query.where('state', 'COMPLETING').orWhere((creating) => creating
      .where('state', 'CREATING')
      .whereRaw('expires_at > clock_timestamp()')))
    .orderBy('updated_at')
    .orderBy('id')
    .limit(limit) as Promise<UploadRecoveryCandidate[]>;
}
