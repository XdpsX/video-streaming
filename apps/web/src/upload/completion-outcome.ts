import type { UploadSessionState } from './contracts.js';

export interface CompletionOutcome {
  canComplete: boolean;
  message: string;
}

export function completionOutcome(state: UploadSessionState): CompletionOutcome {
  switch (state) {
    case 'COMPLETED':
      return {
        canComplete: false,
        message: 'Source verified. One processing job is queued; media validation has not started yet.',
      };
    case 'COMPLETING':
      return {
        canComplete: true,
        message: 'Completion is still pending. Retry completion to continue reconciliation.',
      };
    case 'UPLOADING':
      return {
        canComplete: false,
        message: 'Upload returned to the parts stage. Resume the same file to verify and repair parts before completing.',
      };
    case 'FAILED':
      return {
        canComplete: false,
        message: 'Upload failed during source verification. Start a new upload.',
      };
    case 'EXPIRED':
      return {
        canComplete: false,
        message: 'Upload session expired. Start a new upload.',
      };
    case 'EXPIRING':
      return {
        canComplete: false,
        message: 'Upload session is expiring. Start a new upload after expiration finishes.',
      };
    case 'CREATING':
      return {
        canComplete: false,
        message: 'Upload session is still initializing. Resume later to check its state.',
      };
  }
}
