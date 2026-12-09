import { putPart, uploadApi, UploadApiError, UploadNetworkError, UploadProtocolError, type ActualPart, type PartUrl, type UploadSession } from './api.js';
import { abortIfNeeded, wait } from './cancellation.js';
import { UPLOAD_PART_SIZE_BYTES, type UploadProgress } from './contracts.js';

type ProgressReporter = (progress: UploadProgress) => void;

interface TransferBatchInput {
  file: File;
  session: UploadSession;
  partNumbers: number[];
  signal: AbortSignal;
  heartbeat: UploadHeartbeat;
}

interface UploadHeartbeat {
  assertHealthy(): void;
  stop(): void;
}

function partSize(fileSize: number, partNumber: number, partCount: number): number {
  if (partNumber < partCount) return UPLOAD_PART_SIZE_BYTES;
  return fileSize - UPLOAD_PART_SIZE_BYTES * (partCount - 1);
}

function batches<T>(values: T[], batchSize: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += batchSize) {
    result.push(values.slice(index, index + batchSize));
  }
  return result;
}

function isRetryablePartFailure(error: unknown): boolean {
  if (error instanceof UploadNetworkError) return true;
  if (error instanceof UploadProtocolError) return error.retryable;
  return error instanceof UploadApiError && error.retryable;
}

function reportTransferProgress(
  onProgress: ProgressReporter,
  completedBytes: number,
  file: File,
  detail: string,
): void {
  onProgress({ phase: 'uploading', completedBytes, totalBytes: file.size, detail });
}

async function reconcileStoredParts(
  file: File,
  session: UploadSession,
  signal: AbortSignal,
): Promise<Map<number, ActualPart>> {
  const response = await uploadApi.getParts(session.session_id, signal);
  abortIfNeeded(signal);

  const confirmed = new Map<number, ActualPart>();
  for (const part of response.parts) {
    const expectedSize = partSize(file.size, part.part_number, session.part_count);
    if (part.size !== expectedSize) continue;

    if (!part.confirmed) {
      await uploadApi.reportReceipt(session.session_id, part.part_number, part.etag, part.size, signal);
    }
    confirmed.set(part.part_number, part);
  }
  return confirmed;
}

function startUploadHeartbeat(sessionId: string, signal: AbortSignal): UploadHeartbeat {
  let failure: unknown;
  const heartbeatController = new AbortController();
  const heartbeatSignal = AbortSignal.any([signal, heartbeatController.signal]);
  const timer = setInterval(() => {
    if (heartbeatSignal.aborted) return;
    void uploadApi.heartbeat(sessionId, heartbeatSignal).catch((error: unknown) => {
      if (!signal.aborted && !heartbeatController.signal.aborted) failure = error;
    });
  }, 30_000);

  return {
    assertHealthy() {
      if (failure) throw failure;
    },
    stop() {
      clearInterval(timer);
      heartbeatController.abort();
    },
  };
}

async function loadPartUrls(
  sessionId: string,
  partNumbers: number[],
  signal: AbortSignal,
): Promise<Map<number, PartUrl>> {
  const response = await uploadApi.getPartUrls(sessionId, partNumbers, signal);
  const urlsByNumber = new Map(response.parts.map((part) => [part.part_number, part]));
  for (const partNumber of partNumbers) {
    if (!urlsByNumber.has(partNumber)) {
      throw new UploadProtocolError(
        `API did not return a URL for part ${partNumber}.`,
      );
    }
  }
  return urlsByNumber;
}

function putBatchOnce(
  file: File,
  session: UploadSession,
  partNumbers: number[],
  urlsByNumber: Map<number, PartUrl>,
  signal: AbortSignal,
): { result: Promise<number>; settle(): Promise<void> } {
  const requests = partNumbers.map(async (partNumber) => {
    const partUrl = urlsByNumber.get(partNumber);
    if (!partUrl) throw new UploadProtocolError(`API did not return a URL for part ${partNumber}.`);

    const start = (partNumber - 1) * UPLOAD_PART_SIZE_BYTES;
    const end = Math.min(start + UPLOAD_PART_SIZE_BYTES, file.size);
    const bytes = file.slice(start, end, 'application/octet-stream');
    const result = await putPart(partUrl.url, bytes, partUrl.required_headers, signal);
    const receipt = await uploadApi.reportReceipt(
      session.session_id,
      partNumber,
      result.etag,
      bytes.size,
      signal,
    );
    return receipt.size;
  });

  return {
    result: Promise.all(requests).then((sizes) => sizes.reduce((total, size) => total + size, 0)),
    async settle() {
      await Promise.allSettled(requests);
    },
  };
}

async function transferPartBatch(input: TransferBatchInput): Promise<number> {
  const { file, session, signal, heartbeat } = input;
  let pending = [...input.partNumbers];
  let completedBytes = 0;

  for (let attempt = 0; pending.length > 0 && attempt < 3; attempt += 1) {
    abortIfNeeded(signal);
    heartbeat.assertHealthy();
    const urlsByNumber = await loadPartUrls(session.session_id, pending, signal);
    const batchController = new AbortController();
    const batchSignal = AbortSignal.any([signal, batchController.signal]);
    const batchAttempt = putBatchOnce(file, session, pending, urlsByNumber, batchSignal);

    try {
      completedBytes += await batchAttempt.result;
      pending = [];
    } catch (error) {
      batchController.abort();
      // Settle every sibling PUT before checking storage for ambiguous outcomes.
      // This preserves the ordering needed to avoid a duplicate write on retry.
      await batchAttempt.settle();
      abortIfNeeded(signal);

      if (!isRetryablePartFailure(error) || attempt === 2) throw error;
      heartbeat.assertHealthy();

      const storedParts = await reconcileStoredParts(file, session, signal);
      const recovered = pending.filter((partNumber) => storedParts.has(partNumber));
      for (const partNumber of recovered) {
        const part = storedParts.get(partNumber);
        if (part) completedBytes += part.size;
      }
      pending = pending.filter((partNumber) => !storedParts.has(partNumber));

      if (pending.length > 0) await wait(250 * (2 ** attempt), signal);
    }
  }

  if (pending.length > 0) {
    throw new UploadProtocolError('Storage did not accept this part after three bounded attempts.');
  }
  return completedBytes;
}

export async function transferParts(
  file: File,
  session: UploadSession,
  signal: AbortSignal,
  onProgress: ProgressReporter,
): Promise<void> {
  // Reconcile stored parts first; a prior PUT may have succeeded without its receipt reaching the browser.
  const confirmedParts = await reconcileStoredParts(file, session, signal);
  let completedBytes = [...confirmedParts.values()].reduce((total, part) => total + part.size, 0);
  reportTransferProgress(
    onProgress,
    completedBytes,
    file,
    `Uploading ${confirmedParts.size} of ${session.part_count} parts…`,
  );

  const heartbeat = startUploadHeartbeat(session.session_id, signal);
  try {
    const missingParts = Array.from({ length: session.part_count }, (_, index) => index + 1)
      .filter((partNumber) => !confirmedParts.has(partNumber));

    // Two-part batches cap storage writes while keeping the upload responsive.
    for (const batch of batches(missingParts, 2)) {
      heartbeat.assertHealthy();
      completedBytes += await transferPartBatch({
        file,
        session,
        partNumbers: batch,
        signal,
        heartbeat,
      });
      reportTransferProgress(
        onProgress,
        completedBytes,
        file,
        `Uploaded ${completedBytes.toLocaleString()} of ${file.size.toLocaleString()} bytes.`,
      );
    }
  } finally {
    heartbeat.stop();
  }
  heartbeat.assertHealthy();
}
