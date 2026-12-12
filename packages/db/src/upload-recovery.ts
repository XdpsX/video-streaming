import { UPLOAD_EXPIRATION_PHASE, UPLOAD_POLICY, UPLOAD_RECOVERY_KIND, UPLOAD_SESSION_STATE, type UploadRecoveryCandidate } from '@video-streaming/core';
import type { Database } from './index.js';

export async function listUploadRecoveryCandidates(database: Database, limit: number): Promise<UploadRecoveryCandidate[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > UPLOAD_POLICY.RECOVERY_BATCH_SIZE) {
    throw new TypeError(`Upload recovery candidate limit must be between 1 and ${UPLOAD_POLICY.RECOVERY_BATCH_SIZE}.`);
  }
  const rows = await database('upload_sessions')
    .select('id as sessionId', 'state')
    .select(database.raw(`
      CASE
        WHEN state = ? AND expires_at > clock_timestamp() THEN ?
        WHEN state = ? THEN ?
        ELSE ?
      END AS kind
    `, [UPLOAD_SESSION_STATE.CREATING, UPLOAD_RECOVERY_KIND.INITIALIZE, UPLOAD_SESSION_STATE.COMPLETING, UPLOAD_RECOVERY_KIND.COMPLETE, UPLOAD_RECOVERY_KIND.EXPIRE]))
    .where((query) => query.whereNull('operation_lease_until').orWhereRaw('operation_lease_until <= clock_timestamp()'))
    .andWhere((eligible) => eligible
      .where('state', UPLOAD_SESSION_STATE.CREATING)
      .orWhere('state', UPLOAD_SESSION_STATE.COMPLETING)
      .orWhere((uploading) => uploading.where('state', UPLOAD_SESSION_STATE.UPLOADING).whereRaw('expires_at <= clock_timestamp()'))
      .orWhere((expiring) => expiring
        .where('state', UPLOAD_SESSION_STATE.EXPIRING)
        .andWhere((rights) => rights
          .whereRaw('expiration_phase IS DISTINCT FROM ?', [UPLOAD_EXPIRATION_PHASE.SOURCE_CLEANED])
          .orWhereNull('upload_rights_until')
          .orWhereRaw('upload_rights_until <= clock_timestamp()')))
      // Lease expiry cannot prove a remote create stopped, so keep all expired rows in repeated cleanup scans.
      .orWhere('state', UPLOAD_SESSION_STATE.EXPIRED))
    .orderBy('updated_at')
    .orderBy('id')
    .limit(limit);
  return rows as UploadRecoveryCandidate[];
}
