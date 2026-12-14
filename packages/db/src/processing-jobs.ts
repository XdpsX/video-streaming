import { randomUUID } from 'node:crypto';
import { UPLOAD_POLICY } from '@video-streaming/core';
import type { ClaimedJob, Database } from './index.js';

type Owner = Pick<ClaimedJob, 'jobId' | 'attemptId' | 'ownerToken'>;
type Failure = { code: string; retryable: boolean };
type LockedJob = {
  id: string; video_id: string; current_attempt_id: string; attempt_count: number;
  max_attempts: number; state: 'RUNNING' | 'RETRY_WAIT'; expired: boolean; due: boolean;
};

// Every writer locks slot -> job -> attempt before checking database time.
// A RETRY_WAIT slot remembers the previous token but grants no write authority.
async function lockCurrent(tx: Database, attemptId: string, owner?: Owner): Promise<LockedJob | null> {
  const slot = await tx('execution_slots').where({ slot_number: 1 }).forUpdate().first();
  if (!slot?.job_id || (owner && (slot.job_id !== owner.jobId || slot.owner_token !== owner.ownerToken))) return null;
  const job = await tx('jobs').where({ id: slot.job_id, current_attempt_id: attemptId }).forUpdate().first();
  if (!job || !['RUNNING', 'RETRY_WAIT'].includes(job.state)) return null;
  const attempt = await tx('processing_attempts').where({
    id: attemptId, job_id: job.id, owner_token: slot.owner_token, attempt_number: job.attempt_count,
  }).forUpdate().first();
  if (!attempt) return null;
  if (job.state === 'RUNNING') {
    if (attempt.state !== 'RUNNING' || job.owner_token !== slot.owner_token || attempt.finished_at) return null;
  } else if (owner || !attempt.finished_at || !['RETRY_WAIT', 'ABANDONED'].includes(attempt.state)) return null;

  const timing = await tx.raw(`select
    greatest(j.lease_until, s.lease_until) <= clock_timestamp() as expired,
    least(j.lease_until, s.lease_until) > clock_timestamp() as live,
    j.next_attempt_at <= clock_timestamp() as due
    from jobs j join execution_slots s on s.job_id = j.id where j.id = ?`, [job.id]);
  const { live, expired, due } = timing.rows[0];
  if (owner && !live) return null;
  return { ...job, expired, due };
}

function revision(tx: Database) {
  return { revision: tx.raw('revision + 1'), updated_at: tx.raw('clock_timestamp()') };
}

async function syncSlot(tx: Database, jobId: string, ownerToken: string) {
  await tx('execution_slots').where({ job_id: jobId }).update({
    owner_token: ownerToken, updated_at: tx.raw('clock_timestamp()'),
    lease_until: tx('jobs').select('lease_until').where({ id: jobId }),
  });
}

export async function renewProcessingLease(db: Database, owner: Owner): Promise<boolean> {
  return db.transaction(async tx => {
    const job = await lockCurrent(tx, owner.attemptId, owner);
    if (!job) return false;
    await tx('jobs').where({ id: job.id }).update({
      ...revision(tx),
      lease_until: tx.raw("clock_timestamp() + ? * interval '1 second'", [UPLOAD_POLICY.DEFAULT_EXECUTION_LEASE_SECONDS]),
    });
    await syncSlot(tx, job.id, owner.ownerToken);
    return true;
  });
}

async function closeAttempt(tx: Database, job: LockedJob, failure: Failure, abandoned: boolean) {
  const retry = failure.retryable && job.attempt_count < job.max_attempts;
  const delay = job.attempt_count === 1 ? 5 : 20;
  const state = retry ? 'RETRY_WAIT' : 'FAILED';
  await tx('processing_attempts').where({ id: job.current_attempt_id }).update({
    state: abandoned ? 'ABANDONED' : state, finished_at: tx.raw('clock_timestamp()'), error_code: failure.code,
  });
  await tx('jobs').where({ id: job.id }).update({
    ...revision(tx), state, last_error_code: failure.code, owner_token: null, lease_until: null,
    next_attempt_at: retry ? tx.raw("clock_timestamp() + ? * interval '1 second'", [delay]) : null,
  });
  if (!retry) {
    const changed = await tx('videos').where({ id: job.video_id, state: 'PROCESSING' })
      .update({ ...revision(tx), state: 'FAILED', error_code: failure.code });
    if (changed !== 1) throw new Error('Expected a processing video for the active job');
    await tx('execution_slots').where({ job_id: job.id }).update({
      job_id: null, owner_token: null, lease_until: null, updated_at: tx.raw('clock_timestamp()'),
    });
  }
  return state;
}

// The caller must await child cleanup before reporting failure.
export async function failProcessingAttempt(db: Database, owner: Owner, failure: Failure) {
  return db.transaction(async tx => {
    const job = await lockCurrent(tx, owner.attemptId, owner);
    return job ? closeAttempt(tx, job, failure, false) : null;
  });
}

// Supply the exact attempt verified stopped by the runtime, never infer death from lease expiry.
export async function recoverStoppedAttempt(db: Database, stoppedAttemptId: string) {
  return db.transaction(async tx => {
    const job = await lockCurrent(tx, stoppedAttemptId);
    if (!job || job.state !== 'RUNNING' || !job.expired) return null;
    return closeAttempt(tx, job, { code: 'WORKER_LOST', retryable: true }, true);
  });
}

export async function claimDueRetry(db: Database, stoppedAttemptId: string, attemptId: string = randomUUID()): Promise<ClaimedJob | null> {
  return db.transaction(async tx => {
    const job = await lockCurrent(tx, stoppedAttemptId);
    if (!job || job.state !== 'RETRY_WAIT' || !job.due || job.attempt_count >= job.max_attempts) return null;
    const attemptNumber = job.attempt_count + 1;
    const ownerToken = randomUUID();
    await tx('processing_attempts').insert({
      id: attemptId, job_id: job.id, attempt_number: attemptNumber, owner_token: ownerToken, state: 'RUNNING',
    });
    await tx('jobs').where({ id: job.id }).update({
      ...revision(tx), current_attempt_id: attemptId, attempt_count: attemptNumber, state: 'RUNNING',
      next_attempt_at: null, owner_token: ownerToken,
      lease_until: tx.raw("clock_timestamp() + ? * interval '1 second'", [UPLOAD_POLICY.DEFAULT_EXECUTION_LEASE_SECONDS]),
    });
    await syncSlot(tx, job.id, ownerToken);
    return { jobId: job.id, videoId: job.video_id, attemptId, attemptNumber, ownerToken };
  });
}

// Preallocate the attempt UUID before claim. A lost response can then be reconciled
// with one snapshot. A historical attempt is never sufficient authority to resume.
export type ProcessingSnapshot = {
  jobId: string; videoId: string; attemptNumber: number; ownerToken: string | null;
  attemptState: 'RUNNING' | 'RETRY_WAIT' | 'ABANDONED' | 'FAILED' | 'SUCCEEDED';
  jobState: 'RUNNING' | 'RETRY_WAIT' | 'FAILED' | 'SUCCEEDED';
  errorCode: string | null; nextAttemptAt: Date | null;
};

export async function readProcessingAttempt(db: Database, attemptId: string): Promise<ProcessingSnapshot | null> {
  const result = await db.raw(`select a.state as "attemptState", j.state as "jobState",
    a.job_id as "jobId", j.video_id as "videoId", a.attempt_number as "attemptNumber",
    a.error_code as "errorCode", j.next_attempt_at as "nextAttemptAt",
    case when j.current_attempt_id = a.id and a.state = 'RUNNING' and j.state = 'RUNNING'
      and a.owner_token = j.owner_token and s.owner_token = a.owner_token
      and j.lease_until > clock_timestamp() and s.lease_until > clock_timestamp()
      then a.owner_token end as "ownerToken"
    from processing_attempts a join jobs j on j.id = a.job_id
    left join execution_slots s on s.job_id = j.id where a.id = ?`, [attemptId]);
  return result.rows[0] ?? null;
}
