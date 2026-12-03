import { useEffect, useRef, useState } from 'react';
import { createUploadController } from './controller.js';
import type { UploadProgress } from './contracts.js';
import { loadDraft, type UploadDraft } from './persistence.js';

const uploader = createUploadController();

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function completedUploadMessage(partCount: number): string {
  return `All ${partCount} parts are stored and verified. Upload remains open; completion is not enabled yet.`;
}

export function useUpload() {
  const [draft, setDraft] = useState<UploadDraft | null>(() => loadDraft());
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [status, setStatus] = useState('Choose an MP4 video to begin.');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
    };
  }, []);

  async function run(
    operation: (signal: AbortSignal, notify: (next: UploadProgress) => void) => Promise<string>,
  ): Promise<void> {
    if (active.current || !mounted.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    setProgress(null);
    setStatus('Checking the upload…');
    try {
      const reportProgress = (next: UploadProgress): void => {
        if (!mounted.current || active.current !== controller) return;
        setProgress(next);
        setStatus(next.detail);
      };
      const result = await operation(controller.signal, reportProgress);
      if (controller.signal.aborted) throw new DOMException('Upload was paused.', 'AbortError');
      if (mounted.current) setStatus(result);
    } catch (cause) {
      if (!mounted.current) return;
      if (isAbortError(cause)) {
        setStatus('Upload paused. Choose the same file and resume to continue.');
      } else {
        setError(errorMessage(cause, 'Upload failed.'));
      }
    } finally {
      if (active.current === controller) active.current = null;
      if (mounted.current) {
        setDraft(loadDraft());
        setBusy(false);
      }
    }
  }

  function start(file: File, title: string): Promise<void> {
    return run(async (signal, notify) => {
      const session = await uploader.upload(file, title, signal, notify);
      return completedUploadMessage(session.part_count);
    });
  }

  function resume(file: File): Promise<void> {
    if (!draft?.session_id) return Promise.resolve();
    const sessionId = draft.session_id;
    return run(async (signal, notify) => {
      await uploader.resume(file, sessionId, signal, notify);
      return 'All stored parts are verified. Upload remains open; completion is not enabled yet.';
    });
  }

  function pause(): void {
    active.current?.abort();
  }

  function clearError(): void {
    setError('');
  }

  return {
    draft,
    progress,
    status,
    error,
    busy,
    start,
    resume,
    pause,
    clearError,
  };
}
