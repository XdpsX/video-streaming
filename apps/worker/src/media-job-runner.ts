import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  failProcessingAttempt,
  readProcessingAttempt,
  renewProcessingLease,
  type ClaimedJob,
  type Database,
} from "@video-streaming/db";
import {
  inspectLocalMedia,
  MediaInspectionError,
  type Inspection,
} from "@video-streaming/media";
import type { UploadStorage } from "@video-streaming/storage";
import {
  ProcessingLeaseLostError,
  withProcessingLease,
} from "./processing-lease.js";

export class SourceIntegrityError extends Error {}

export type FailureTransition = 'FAILED' | 'RETRY_WAIT' | 'NOT_APPLIED' | 'UNCERTAIN';

export class ProcessingFailureOutcomeError extends AggregateError {
  readonly jobId: string;
  readonly attemptId: string;
  readonly processingError: unknown;
  readonly failureCode: string;
  readonly transition: FailureTransition;
  readonly recordingError: unknown;
  readonly reconciliationError: unknown;
  readonly snapshot: Awaited<ReturnType<typeof readProcessingAttempt>>;

  constructor(input: {
    jobId: string;
    attemptId: string;
    processingError: unknown;
    failureCode: string;
    transition: FailureTransition;
    recordingError?: unknown;
    reconciliationError?: unknown;
    snapshot?: Awaited<ReturnType<typeof readProcessingAttempt>>;
  }) {
    const errors = [input.processingError];
    if (input.recordingError !== undefined) errors.push(input.recordingError);
    if (input.reconciliationError !== undefined) errors.push(input.reconciliationError);
    super(errors, `Processing attempt ${input.attemptId} failed (${input.transition})`, { cause: input.processingError });
    this.name = 'ProcessingFailureOutcomeError';
    this.jobId = input.jobId;
    this.attemptId = input.attemptId;
    this.processingError = input.processingError;
    this.failureCode = input.failureCode;
    this.transition = input.transition;
    this.recordingError = input.recordingError;
    this.reconciliationError = input.reconciliationError;
    this.snapshot = input.snapshot ?? null;
  }
}

function reportCleanupFailure(workspace: string, error: unknown) {
  process.stderr.write(JSON.stringify({
    event: 'media_workspace_cleanup_failed', workspace,
    error: error instanceof Error ? error.message : String(error),
  }) + '\n');
}

/** The encoder callback owns the handoff until encoding/publication or cancellation completes. */
export async function runMediaJob(
  db: Database,
  storage: UploadStorage,
  claim: ClaimedJob,
  workspaceRoot: string,
  shutdown: AbortSignal,
  encode: (input: {
    file: string;
    inspection: Inspection;
    signal: AbortSignal;
  }) => Promise<void>,
  operations: {
    inspect?: typeof inspectLocalMedia;
    removeWorkspace?: (workspace: string) => Promise<void>;
    reportCleanupFailure?: typeof reportCleanupFailure;
  } = {},
): Promise<void> {
  try {
    await withProcessingLease(
      () => renewProcessingLease(db, claim),
      shutdown,
      async (signal) => {
        const source = await db("jobs as j")
          .join("upload_sessions as u", "u.video_id", "j.video_id")
          .where({
            "j.id": claim.jobId,
            "j.current_attempt_id": claim.attemptId,
            "j.owner_token": claim.ownerToken,
            "j.state": "RUNNING",
            "u.state": "COMPLETED",
          })
          .select("u.source_key", "u.declared_size", "u.identity_digest")
          .first();
        if (!source?.source_key)
          throw new SourceIntegrityError("Completed upload source is missing");
        const size = Number(source.declared_size);
        if (!Number.isSafeInteger(size) || size <= 0 || size > 500_000_000)
          throw new SourceIntegrityError("Invalid declared size");
        const request = {
          bucket: storage.bucket,
          key: String(source.source_key),
          signal,
        };
        const head = await storage.headSource(request);
        if (head.contentLength !== size)
          throw new SourceIntegrityError("Source size differs from upload");
        const workspace = await mkdtemp(
          path.join(workspaceRoot, claim.attemptId + "-"),
        );
        let cleanupFailed = false;
        let cleanupFailure: unknown;
        try {
          const file = path.join(workspace, "source.mp4");
          const hash = createHash("sha256");
          let received = 0;
          const counter = new Transform({
            transform(chunk: Buffer, _encoding, done) {
              received += chunk.length;
              if (received > size)
                return done(
                  new SourceIntegrityError("Source exceeds declared size"),
                );
              hash.update(chunk);
              done(null, chunk);
            },
          });
          const body = await storage.readSource(request);
          await pipeline(
            body,
            counter,
            createWriteStream(file, { flags: "wx", mode: 0o600 }),
            { signal },
          );
          if (
            received !== size ||
            hash.digest("hex") !== source.identity_digest
          )
            throw new SourceIntegrityError(
              "Source size or SHA-256 differs from upload",
            );
          const inspection = await (operations.inspect ?? inspectLocalMedia)(file, {
            workspace,
            signal,
          });
          signal.throwIfAborted();
          await encode({ file, inspection, signal });
        } finally {
          // Only this mkdtemp directory is ours. Never remove the configured root.
          try {
            if (operations.removeWorkspace) await operations.removeWorkspace(workspace);
            else await rm(workspace, { recursive: true, force: true });
          } catch (cleanupError) {
            cleanupFailed = true;
            cleanupFailure = cleanupError;
            try {
              (operations.reportCleanupFailure ?? reportCleanupFailure)(workspace, cleanupError);
            } catch {
              // A diagnostic failure must not replace the processing error either.
            }
          }
        }
        // Reached only when processing succeeded. An earlier throw keeps its identity.
        if (cleanupFailed) throw cleanupFailure;
      },
    );
  } catch (error) {
    if (error instanceof ProcessingLeaseLostError) throw error;
    const media = error instanceof MediaInspectionError;
    const transientMedia = media && ['MEDIA_TIMEOUT', 'MEDIA_TOOL_SIGNAL', 'MEDIA_CANCELLED'].includes(error.code);
    const terminal = error instanceof SourceIntegrityError || (media && !transientMedia);
    const code =
      media
        ? error.code
        : terminal
          ? "SOURCE_INTEGRITY"
          : "PROCESSING_INTERRUPTED";
    // Cleanup and child close have completed before the guarded transition.
    let transition: Awaited<ReturnType<typeof failProcessingAttempt>>;
    try {
      transition = await failProcessingAttempt(db, claim, { code, retryable: !terminal });
    } catch (recordingError) {
      let snapshot: Awaited<ReturnType<typeof readProcessingAttempt>> = null;
      let reconciliationError: unknown;
      try {
        snapshot = await readProcessingAttempt(db, claim.attemptId);
      } catch (diagnosticError) {
        reconciliationError = diagnosticError;
      }
      const transition: FailureTransition = snapshot?.errorCode === code &&
        ((snapshot.jobState === 'FAILED' && snapshot.attemptState === 'FAILED') ||
          (snapshot.jobState === 'RETRY_WAIT' && snapshot.attemptState === 'RETRY_WAIT'))
        ? snapshot.jobState
        : 'UNCERTAIN';
      throw new ProcessingFailureOutcomeError({
        jobId: claim.jobId, attemptId: claim.attemptId, processingError: error,
        failureCode: code, transition,
        recordingError, reconciliationError, snapshot,
      });
    }
    throw new ProcessingFailureOutcomeError({
      jobId: claim.jobId, attemptId: claim.attemptId, processingError: error,
      failureCode: code, transition: transition ?? 'NOT_APPLIED',
    });
  }
}
