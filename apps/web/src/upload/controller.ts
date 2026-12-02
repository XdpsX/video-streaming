import { hashFile } from './hash.js';
import { uploadApi, putPart, type ActualPart, type PartUrl, type UploadSession } from './api.js';
import { loadDraft, saveDraft, type UploadDraft } from './persistence.js';

const MAX_FILE_SIZE = 500_000_000;
const PART_SIZE = 16_777_216;

export interface UploadProgress {
  phase: 'hashing' | 'creating' | 'uploading' | 'waiting';
  completedBytes: number;
  totalBytes: number;
  detail: string;
}

export interface UploadControllerDependencies {
  hash: typeof hashFile;
  loadDraft: typeof loadDraft;
  saveDraft: typeof saveDraft;
  api: typeof uploadApi;
  putPart: typeof putPart;
}

const defaults: UploadControllerDependencies = { hash: hashFile, loadDraft, saveDraft, api: uploadApi, putPart };

function abortIfNeeded(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Upload was paused.', 'AbortError');
}

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    abortIfNeeded(signal);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    const abort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('Upload was paused.', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

function expectedPartSize(fileSize: number, partNumber: number, partCount: number): number {
  return partNumber < partCount ? PART_SIZE : fileSize - PART_SIZE * (partCount - 1);
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

function draftMatches(draft: UploadDraft | null, file: File, title: string, digest: string): draft is UploadDraft {
  return Boolean(draft && draft.title === title && draft.filename === file.name && draft.declared_size === file.size &&
    draft.last_modified === file.lastModified && draft.identity_digest === digest);
}

async function putWithRetry(
  dependencies: UploadControllerDependencies,
  partUrl: PartUrl,
  bytes: Blob,
  signal: AbortSignal,
): Promise<{ etag: string }> {
  for (let attempt = 0; ; attempt += 1) {
    abortIfNeeded(signal);
    try {
      return await dependencies.putPart(partUrl.url, bytes, partUrl.required_headers, signal);
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (attempt >= 2 || (status !== undefined && status < 500 && status !== 429)) throw error;
      await wait(250 * (2 ** attempt), signal);
    }
  }
}

export function createUploadController(overrides: Partial<UploadControllerDependencies> = {}) {
  const dependencies = { ...defaults, ...overrides };

  async function upload(file: File, title: string, signal: AbortSignal, onProgress: (progress: UploadProgress) => void = () => undefined): Promise<UploadSession> {
    const normalizedTitle = title.trim();
    if (!file.size || file.size > MAX_FILE_SIZE) throw new Error(`Choose a file between 1 and ${MAX_FILE_SIZE.toLocaleString()} bytes.`);
    if (!normalizedTitle || normalizedTitle.length > 120) throw new Error('Title must contain 1 to 120 characters.');

    onProgress({ phase: 'hashing', completedBytes: 0, totalBytes: file.size, detail: 'Calculating file identity…' });
    const digest = await dependencies.hash(file, signal, (loaded, total) => {
      onProgress({ phase: 'hashing', completedBytes: loaded, totalBytes: total, detail: 'Calculating SHA-256 in a background worker…' });
    });
    abortIfNeeded(signal);

    const currentDraft = dependencies.loadDraft();
    const draft: UploadDraft = draftMatches(currentDraft, file, normalizedTitle, digest)
      ? currentDraft
      : {
        request_key: crypto.randomUUID(),
        title: normalizedTitle,
        filename: file.name,
        declared_size: file.size,
        last_modified: file.lastModified,
        identity_algorithm: 'sha256',
        identity_digest: digest,
      };
    const payload = {
      title: draft.title,
      filename: draft.filename,
      declared_size: draft.declared_size,
      identity_algorithm: draft.identity_algorithm,
      identity_digest: draft.identity_digest,
    };
    // Persist the request identity before any mutation reaches the API.
    dependencies.saveDraft(draft);
    onProgress({ phase: 'creating', completedBytes: 0, totalBytes: file.size, detail: 'Creating or rediscovering the upload session…' });
    let session = await dependencies.api.createSession(draft.request_key, payload, signal);
    if (session.state === 'CREATING') {
      for (let attempt = 0; attempt < 5 && session.state === 'CREATING'; attempt += 1) {
        onProgress({ phase: 'waiting', completedBytes: 0, totalBytes: file.size, detail: 'Waiting for storage initialization…' });
        await wait(500 * (attempt + 1), signal);
        session = await dependencies.api.createSession(draft.request_key, payload, signal);
      }
    }
    if (session.state !== 'UPLOADING') throw new Error(`Upload session is ${session.state}; it cannot accept parts.`);
    const persisted = { ...draft, session_id: session.session_id };
    dependencies.saveDraft(persisted);

    const initiallyStored = await dependencies.api.getParts(session.session_id, signal);
    const validByNumber = new Map<number, ActualPart>();
    for (const part of initiallyStored.parts) {
      const expected = expectedPartSize(file.size, part.part_number, session.part_count);
      if (part.size === expected) validByNumber.set(part.part_number, part);
    }
    let completedBytes = 0;
    for (const part of validByNumber.values()) {
      if (!part.confirmed) await dependencies.api.reportReceipt(session.session_id, part.part_number, part.etag, part.size, signal);
      completedBytes += part.size;
    }
    onProgress({ phase: 'uploading', completedBytes, totalBytes: file.size, detail: `Uploading ${validByNumber.size} of ${session.part_count} parts…` });

    let heartbeatFailure: unknown;
    const heartbeatTimer = setInterval(() => {
      if (!signal.aborted) void dependencies.api.heartbeat(session.session_id, signal).catch((error: unknown) => { heartbeatFailure = error; });
    }, 30_000);
    try {
      const missing = Array.from({ length: session.part_count }, (_, index) => index + 1).filter((part) => !validByNumber.has(part));
      for (const batch of chunks(missing, 2)) {
        abortIfNeeded(signal);
        if (heartbeatFailure) throw heartbeatFailure;
        const urlResponse = await dependencies.api.getPartUrls(session.session_id, batch, signal);
        const byNumber = new Map(urlResponse.parts.map((part) => [part.part_number, part]));
        const batchController = new AbortController();
        const batchSignal = AbortSignal.any([signal, batchController.signal]);
        const requests = batch.map(async (partNumber) => {
          const url = byNumber.get(partNumber);
          if (!url) throw new Error(`API did not return a URL for part ${partNumber}.`);
          const start = (partNumber - 1) * PART_SIZE;
          const end = Math.min(start + PART_SIZE, file.size);
          const bytes = file.slice(start, end, 'application/octet-stream');
          const result = await putWithRetry(dependencies, url, bytes, batchSignal);
          const receipt = await dependencies.api.reportReceipt(session.session_id, partNumber, result.etag, bytes.size, batchSignal);
          return receipt.size;
        });
        let results: number[];
        try {
          results = await Promise.all(requests);
        } catch (error) {
          batchController.abort();
          await Promise.allSettled(requests);
          throw error;
        }
        completedBytes += results.reduce((sum, size) => sum + size, 0);
        onProgress({ phase: 'uploading', completedBytes, totalBytes: file.size, detail: `Uploaded ${completedBytes.toLocaleString()} of ${file.size.toLocaleString()} bytes.` });
      }
    } finally {
      clearInterval(heartbeatTimer);
    }
    if (heartbeatFailure) throw heartbeatFailure;
    return session;
  }

  return { upload };
}
