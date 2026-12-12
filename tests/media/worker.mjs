import process from 'node:process';
/* global AbortController */
import pg from 'pg';
import { runMediaProcess } from '../../packages/media/src/process.ts';

const stop = new AbortController();
process.once('SIGTERM', () => stop.abort());
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
db.on('error', () => stop.abort());
await db.connect();
const { rows } = await db.query('select pg_backend_pid() as pid');
try {
  await runMediaProcess('ffmpeg', [
    '-nostdin', '-v', 'error', '-re', '-f', 'lavfi', '-i', 'color=s=16x16:r=10',
    '-progress', 'pipe:1', '-f', 'null', '-',
  ], {
    signal: stop.signal, timeoutMs: 30000, stdoutLimit: 65536, stderrLimit: 4096,
    onSpawn(child) {
      child.stdout.once('data', () => {
        process.stdout.write(JSON.stringify({ child: child.pid, backend: rows[0].pid }) + '\n');
        if (process.argv.includes('--crash')) {
          process.kill(child.pid, 'SIGSTOP');
          process.kill(process.pid, 'SIGKILL');
        }
      });
    },
  });
  throw new Error('FFmpeg exited before cancellation');
} catch (error) {
  if (error.name !== 'AbortError') throw error;
} finally {
  await db.end();
}
