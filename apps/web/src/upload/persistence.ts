export interface UploadDraft {
  request_key: string;
  title: string;
  filename: string;
  declared_size: number;
  last_modified: number;
  identity_algorithm: 'sha256';
  identity_digest: string;
  session_id?: string;
}

const STORAGE_KEY = 'video-streaming.upload-draft.v1';

export function loadDraft(): UploadDraft | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (!value || typeof value !== 'object') return null;
    const draft = value as Partial<UploadDraft>;
    if (typeof draft.request_key !== 'string' || typeof draft.title !== 'string' ||
      typeof draft.filename !== 'string' || typeof draft.declared_size !== 'number' ||
      typeof draft.identity_digest !== 'string' || draft.identity_algorithm !== 'sha256') return null;
    return draft as UploadDraft;
  } catch {
    return null;
  }
}

export function saveDraft(draft: UploadDraft): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
}

export function clearDraft(): void {
  localStorage.removeItem(STORAGE_KEY);
}
