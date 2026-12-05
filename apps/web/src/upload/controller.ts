import { hashFile } from './hash.js';
import { UploadProtocolError, uploadApi, putPart, type UploadSession } from './api.js';
import { loadDraft, saveDraft, type UploadDraft } from './persistence.js';
import { abortIfNeeded, wait } from './cancellation.js';
import { transferParts } from './part-transfer.js';
import { MAX_UPLOAD_SIZE_BYTES, UPLOAD_PART_SIZE_BYTES, type UploadProgress } from './contracts.js';

export type { UploadProgress } from './contracts.js';

type UploadApiPort = Pick<typeof uploadApi, 'createSession' | 'getSession' | 'getParts' | 'getPartUrls' | 'reportReceipt' | 'heartbeat'> &
  Partial<Pick<typeof uploadApi, 'completeSession'>>;

export interface UploadControllerDependencies {
  hash: typeof hashFile;
  loadDraft: typeof loadDraft;
  saveDraft: typeof saveDraft;
  api: UploadApiPort;
  putPart: typeof putPart;
}

const defaults: UploadControllerDependencies = { hash: hashFile, loadDraft, saveDraft, api: uploadApi, putPart };

function draftMatches(draft: UploadDraft | null, file: File, title: string, digest: string): draft is UploadDraft {
  return Boolean(draft && draft.title === title && draft.filename === file.name && draft.declared_size === file.size &&
    draft.identity_digest === digest);
}

function sessionMatchesFile(session: UploadSession, file: File): boolean {
  return session.declared_size === file.size &&
    session.part_size === UPLOAD_PART_SIZE_BYTES &&
    session.part_count === Math.ceil(file.size / UPLOAD_PART_SIZE_BYTES);
}

export function createUploadController(overrides: Partial<UploadControllerDependencies> = {}) {
  const dependencies = { ...defaults, ...overrides };

  async function upload(file: File, title: string, signal: AbortSignal, onProgress: (progress: UploadProgress) => void = () => undefined): Promise<UploadSession> {
    const normalizedTitle = title.trim();
    if (!file.size || file.size > MAX_UPLOAD_SIZE_BYTES) throw new Error(`Choose a file between 1 and ${MAX_UPLOAD_SIZE_BYTES.toLocaleString()} bytes.`);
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
    if (!sessionMatchesFile(session, file)) {
      throw new UploadProtocolError('The upload session does not match the selected file.');
    }
    const persisted = { ...draft, session_id: session.session_id };
    dependencies.saveDraft(persisted);

    await transferParts(dependencies, file, session, signal, onProgress);
    return session;
  }

  async function resume(
    file: File,
    sessionId: string,
    signal: AbortSignal,
    onProgress: (progress: UploadProgress) => void = () => undefined,
  ): Promise<UploadSession> {
    if (!file.size || file.size > MAX_UPLOAD_SIZE_BYTES) throw new Error(`Choose a file between 1 and ${MAX_UPLOAD_SIZE_BYTES.toLocaleString()} bytes.`);
    const draft = dependencies.loadDraft();
    if (!draft || draft.session_id !== sessionId || draft.identity_algorithm !== 'sha256') {
      throw new Error('No saved upload matches this session. Start the upload again to create a new session.');
    }
    onProgress({ phase: 'hashing', completedBytes: 0, totalBytes: file.size, detail: 'Rechecking file identity before resume…' });
    const digest = await dependencies.hash(file, signal, (loaded, total) => {
      onProgress({ phase: 'hashing', completedBytes: loaded, totalBytes: total, detail: 'Calculating SHA-256 in a background worker…' });
    });
    abortIfNeeded(signal);
    if (file.size !== draft.declared_size || digest !== draft.identity_digest) {
      throw new Error('The selected file does not match the saved upload identity.');
    }

    let session = await dependencies.api.getSession(sessionId, signal);
    for (let attempt = 0; session.state === 'COMPLETING' && attempt < 8; attempt += 1) {
      onProgress({ phase: 'waiting', completedBytes: 0, totalBytes: file.size, detail: 'The session is completing; checking status…' });
      await wait(Math.min(500 * (2 ** attempt), 4_000), signal);
      session = await dependencies.api.getSession(sessionId, signal);
    }
    if (session.state !== 'UPLOADING') return session;
    if (!sessionMatchesFile(session, file)) {
      throw new Error('The selected file does not match the saved upload session.');
    }
    await transferParts(dependencies, file, session, signal, onProgress);
    return session;
  }

  async function complete(
    file: File,
    sessionId: string,
    signal: AbortSignal,
    onProgress: (progress: UploadProgress) => void = () => undefined,
  ): Promise<UploadSession> {
    const draft = dependencies.loadDraft();
    if (!draft || draft.session_id !== sessionId || draft.identity_algorithm !== 'sha256') {
      throw new Error('No saved upload matches this session.');
    }
    onProgress({ phase: 'hashing', completedBytes: 0, totalBytes: file.size, detail: 'Checking the selected file before completion…' });
    const digest = await dependencies.hash(file, signal, (loaded, total) => {
      onProgress({ phase: 'hashing', completedBytes: loaded, totalBytes: total, detail: 'Rechecking SHA-256 before completion…' });
    });
    abortIfNeeded(signal);
    if (file.size !== draft.declared_size || digest !== draft.identity_digest) {
      throw new Error('The selected file does not match the saved upload identity.');
    }

    let session = await dependencies.api.getSession(sessionId, signal);
    if (session.state === 'UPLOADING') {
      const parts = await dependencies.api.getParts(sessionId, signal);
      if (parts.missing_part_numbers.length || parts.parts.some((part) => !part.confirmed)) {
        throw new Error('Some upload parts are still missing or unverified. Resume the upload before completing it.');
      }
    }
    if (session.state !== 'COMPLETED') {
      if (!dependencies.api.completeSession) throw new UploadProtocolError('Upload completion is not supported by this API client.');
      session = await dependencies.api.completeSession(sessionId, signal);
    }
    for (let attempt = 0; session.state === 'COMPLETING' && attempt < 8; attempt += 1) {
      onProgress({ phase: 'waiting', completedBytes: file.size, totalBytes: file.size, detail: 'Verifying the assembled source and recording the processing job…' });
      await wait(Math.min(500 * (2 ** attempt), 4_000), signal);
      session = await dependencies.api.getSession(sessionId, signal);
    }
    return session;
  }

  return { upload, resume, complete };
}
