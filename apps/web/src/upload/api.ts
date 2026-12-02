export interface UploadSession {
  video_id: string;
  session_id: string;
  state: string;
  status_url: string;
  expires_at: string;
  declared_size: number;
  part_size: number;
  part_count: number;
}

export interface ActualPart {
  part_number: number;
  etag: string;
  size: number;
  confirmed: boolean;
}

export interface PartUrl {
  part_number: number;
  method: 'PUT';
  url: string;
  required_headers: Record<string, string>;
  expires_at: string;
}

async function request<T>(path: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { ...init, ...(signal ? { signal } : {}) });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof payload.detail === 'string' ? payload.detail : `Request failed with HTTP ${response.status}.`;
    const error = new Error(message) as Error & { status?: number; code?: string; retryable?: boolean };
    error.status = response.status;
    if (typeof payload.code === 'string') error.code = payload.code;
    error.retryable = payload.retryable === true;
    throw error;
  }
  return payload as T;
}

export const uploadApi = {
  createSession(idempotencyKey: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<UploadSession> {
    return request('/api/v1/upload-sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    }, signal);
  },
  getSession(sessionId: string, signal?: AbortSignal): Promise<UploadSession> {
    return request(`/api/v1/upload-sessions/${sessionId}`, { method: 'GET' }, signal);
  },
  getParts(sessionId: string, signal?: AbortSignal): Promise<{ parts: ActualPart[]; missing_part_numbers: number[] }> {
    return request(`/api/v1/upload-sessions/${sessionId}/parts`, { method: 'GET' }, signal);
  },
  getPartUrls(sessionId: string, partNumbers: number[], signal?: AbortSignal): Promise<{ parts: PartUrl[] }> {
    return request(`/api/v1/upload-sessions/${sessionId}/part-urls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ part_numbers: partNumbers }),
    }, signal);
  },
  reportReceipt(sessionId: string, partNumber: number, etag: string, size: number, signal?: AbortSignal): Promise<ActualPart> {
    return request(`/api/v1/upload-sessions/${sessionId}/parts/${partNumber}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ etag, size }),
    }, signal);
  },
  heartbeat(sessionId: string, signal?: AbortSignal): Promise<{ session_id: string; last_activity_at: string; expires_at: string }> {
    return request(`/api/v1/upload-sessions/${sessionId}/heartbeat`, { method: 'POST' }, signal);
  },
};

export async function putPart(url: string, bytes: Blob, headers: Record<string, string>, signal: AbortSignal): Promise<{ etag: string }> {
  const response = await fetch(url, { method: 'PUT', body: bytes, headers, signal });
  if (!response.ok) {
    const error = new Error(`Storage rejected this part with HTTP ${response.status}.`) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  const etag = response.headers.get('ETag');
  if (!etag) throw new Error('Storage accepted the part but did not expose its ETag through CORS.');
  return { etag };
}
