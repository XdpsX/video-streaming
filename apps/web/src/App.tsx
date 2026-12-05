import { useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { useUpload } from './upload/useUpload.js';

export function App() {
  const [file, setFile] = useState<File | null>(null);
  const { draft, progress, status, error, busy, canComplete, start, resume, complete, pause, clearError } = useUpload();
  const [title, setTitle] = useState(() => draft?.title ?? '');
  const percent = useMemo(() => progress?.totalBytes ? Math.round(progress.completedBytes / progress.totalBytes * 100) : 0, [progress]);

  function chooseFile(event: ChangeEvent<HTMLInputElement>): void {
    const selected = event.currentTarget.files?.[0] ?? null;
    setFile(selected);
    setTitle((current) => current || selected?.name.replace(/\.[^.]+$/, '') || '');
    clearError();
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (file) await start(file, title);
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
          <button className="primary" type="submit" disabled={!file || busy}>Start upload</button>
          {draft?.session_id && <button className="secondary" type="button" disabled={!file || busy} onClick={() => file && void resume(file)}>Resume saved upload</button>}
          {draft?.session_id && canComplete && <button className="secondary" type="button" disabled={!file || busy} onClick={() => file && void complete(file)}>Complete upload</button>}
          {busy && <button type="button" className="secondary" onClick={pause}>Pause</button>}
        </div>
        <p className="status" role="status">{status}</p>
        {error && <p className="error" role="alert">{error}</p>}
      </form>

      <p className="note">Completion verifies the assembled bytes and queues one validation job. It does not confirm that the video is playable.</p>
    </main>
  );
}
