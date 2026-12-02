import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { createUploadController, type UploadProgress } from './upload/controller.js';

const uploader = createUploadController();

export function App() {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [status, setStatus] = useState('Choose an MP4 video to begin.');
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const percent = useMemo(() => progress?.totalBytes ? Math.round(progress.completedBytes / progress.totalBytes * 100) : 0, [progress]);

  function chooseFile(event: ChangeEvent<HTMLInputElement>): void {
    const selected = event.currentTarget.files?.[0] ?? null;
    setFile(selected);
    setTitle((current) => current || selected?.name.replace(/\.[^.]+$/, '') || '');
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!file) return;
    const operation = new AbortController();
    active.current = operation;
    setError('');
    setStatus('Starting upload…');
    try {
      const session = await uploader.upload(file, title, operation.signal, (next) => {
        setProgress(next);
        setStatus(next.detail);
      });
      setStatus(`All ${session.part_count} parts are stored and verified. Upload remains open; completion is not enabled yet.`);
    } catch (cause) {
      if (cause instanceof Error && cause.name === 'AbortError') setStatus('Upload paused. Choose Resume to continue this file.');
      else setError(cause instanceof Error ? cause.message : 'Upload failed.');
    } finally {
      if (active.current === operation) active.current = null;
    }
  }

  return (
    <main className="page">
      <header className="hero">
        <p className="eyebrow">LOCAL VIDEO LIBRARY</p>
        <h1>Upload a video</h1>
        <p className="intro">The browser sends video parts directly to private storage. The API records the session and verifies each part receipt.</p>
      </header>

      <form className="upload-card" onSubmit={(event) => void submit(event)}>
        <label className="field">
          <span>Video title</span>
          <input value={title} maxLength={120} required onChange={(event) => setTitle(event.currentTarget.value)} placeholder="A name people will recognize" />
        </label>
        <label className="field">
          <span>Video file</span>
          <input type="file" accept="video/*" required onChange={chooseFile} />
        </label>

        {file && <p className="file-summary">{file.name} · {file.size.toLocaleString()} bytes</p>}
        {progress && (
          <div className="progress-block">
            <div className="progress-label"><span>{progress.phase === 'hashing' ? 'File identity' : 'Upload progress'}</span><span>{percent}%</span></div>
            <progress value={progress.completedBytes} max={progress.totalBytes} />
          </div>
        )}
        <div className="actions">
          <button className="primary" type="submit" disabled={!file || Boolean(active.current)}>
            {status.startsWith('Upload paused') ? 'Resume upload' : 'Start upload'}
          </button>
          {active.current && <button type="button" className="secondary" onClick={() => active.current?.abort()}>Pause</button>}
        </div>
        <p className="status" role="status">{status}</p>
        {error && <p className="error" role="alert">{error}</p>}
      </form>

      <p className="note">This step does not complete the upload or start video processing. Keep this page open until all parts are verified.</p>
    </main>
  );
}
