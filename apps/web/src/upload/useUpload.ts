import { useEffect, useRef, useState } from 'react';
import { createUploadController } from './controller.js';
import { completionOutcome } from './completion-outcome.js';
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
  return `All ${partCount} parts are stored and verified. The source is ready to complete.`;
}

export function useUpload() {
  const [draft, setDraft] = useState<UploadDraft | null>(() => loadDraft());
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [status, setStatus] = useState('Choose an MP4 video to begin.');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [canComplete, setCanComplete] = useState(false);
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
      setCanComplete(true);
      return completedUploadMessage(session.part_count);
    });
  }

  function resume(file: File): Promise<void> {
    if (!draft?.session_id) return Promise.resolve();
    const sessionId = draft.session_id;
    return run(async (signal, notify) => {
      const session = await uploader.resume(file, sessionId, signal, notify);
      if (session.state === 'UPLOADING') {
        setCanComplete(true);
        return 'All stored parts are verified. The source is ready to complete.';
      }
      const outcome = completionOutcome(session.state);
      setCanComplete(outcome.canComplete);
      return outcome.message;
    });
  }

  function complete(file: File): Promise<void> {
    if (!draft?.session_id) return Promise.resolve();
    const sessionId = draft.session_id;
    return run(async (signal, notify) => {
      const session = await uploader.complete(file, sessionId, signal, notify);
      const outcome = completionOutcome(session.state);
      setCanComplete(outcome.canComplete);
      return outcome.message;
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
    canComplete,
    start,
    resume,
    complete,
    pause,
    clearError,
  };
}
