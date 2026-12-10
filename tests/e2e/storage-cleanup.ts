import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { UploadStorage } from '@video-streaming/storage';

export interface StorageCleanupEntry {
  bucket: string;
  key: string;
  uploadId?: string;
  abortMultipart: boolean;
  deleteSource: boolean;
}

type StorageCleanup = Pick<UploadStorage, 'abortMultipart' | 'deleteSource'>;

export function uploadCleanupLedgerPath(projectRoot = process.cwd()): string {
  const rootId = createHash('sha256').update(resolve(projectRoot)).digest('hex').slice(0, 16);
  return join(resolve(projectRoot), '.tmp', `upload-storage-cleanup-${rootId}.json`);
}

export async function readUploadCleanupLedger(path: string): Promise<StorageCleanupEntry[]> {
  let content: string;
  try {
    content = await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }

  const entries: unknown = JSON.parse(content);
  if (!Array.isArray(entries) || entries.some((entry) => (
    !entry || typeof entry !== 'object'
    || typeof entry.bucket !== 'string'
    || typeof entry.key !== 'string'
    || (entry.uploadId !== undefined && typeof entry.uploadId !== 'string')
    || typeof entry.abortMultipart !== 'boolean'
    || typeof entry.deleteSource !== 'boolean'
    || (entry.abortMultipart && !entry.uploadId)
  ))) {
    throw new Error(`Upload storage cleanup ledger is invalid: ${path}`);
  }
  return entries as StorageCleanupEntry[];
}

export async function writeUploadCleanupLedger(path: string, entries: StorageCleanupEntry[]): Promise<void> {
  if (entries.length === 0) {
    await rm(path, { force: true });
    return;
  }

  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(entries, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

export async function cleanupStorageEntries(
  storage: StorageCleanup,
  entries: StorageCleanupEntry[],
): Promise<{ remaining: StorageCleanupEntry[]; errors: Error[] }> {
  const remaining: StorageCleanupEntry[] = [];
  const errors: Error[] = [];

  for (const entry of entries) {
    let abortMultipart = entry.abortMultipart;
    let deleteSource = entry.deleteSource;
    if (abortMultipart && entry.uploadId) {
      try {
        await storage.abortMultipart({ bucket: entry.bucket, key: entry.key, uploadId: entry.uploadId });
        abortMultipart = false;
      } catch (error) {
        if (error instanceof Error && error.name === 'NoSuchUpload') abortMultipart = false;
        else errors.push(new Error(`Could not abort fixture ${entry.key}`, { cause: error }));
      }
    }
    if (deleteSource) {
      try {
        await storage.deleteSource({ bucket: entry.bucket, key: entry.key });
        deleteSource = false;
      } catch (error) {
        errors.push(new Error(`Could not delete fixture ${entry.key}`, { cause: error }));
      }
    }
    if (abortMultipart || deleteSource) remaining.push({ ...entry, abortMultipart, deleteSource });
  }

  return { remaining, errors };
}

export async function throwSetupFailure(setupError: unknown, cleanup: () => Promise<void>): Promise<never> {
  try {
    await cleanup();
  } catch (cleanupError) {
    throw new AggregateError([setupError, cleanupError], 'Upload browser setup failed and cleanup also failed.', { cause: cleanupError });
  }
  throw setupError;
}
