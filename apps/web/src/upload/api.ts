import {
  MAX_UPLOAD_PARTS,
  MAX_UPLOAD_SIZE_BYTES,
  UPLOAD_PART_SIZE_BYTES,
  type CreateUploadSessionRequest,
  type UploadSessionState,
} from './contracts.js';

export interface UploadSession {
  video_id: string;
  session_id: string;
  state: UploadSessionState;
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

export interface UploadPartsResponse {
  parts: ActualPart[];
  missing_part_numbers: number[];
}

export interface PartUrlsResponse {
  parts: PartUrl[];
}

export interface HeartbeatResponse {
  session_id: string;
  last_activity_at: string;
  expires_at: string;
}

export interface VideoStatus {
  video_id: string;
  state: 'UPLOADING' | 'QUEUED' | 'PROCESSING' | 'READY' | 'FAILED' | 'EXPIRED';
  attempt_count: number;
  max_attempts: number;
  can_play: boolean;
  error: { code: string; message: string } | null;
}

export class UploadApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'UploadApiError';
  }
}

export class UploadNetworkError extends Error {
  readonly retryable = true;

  constructor(message = 'The network request failed.') {
    super(message);
    this.name = 'UploadNetworkError';
  }
}

export class UploadProtocolError extends Error {
  constructor(message: string, readonly retryable = false) {
    super(message);
    this.name = 'UploadProtocolError';
  }
}

type PayloadParser<T> = (payload: unknown) => T;

const uploadSessionStates: readonly UploadSessionState[] = [
  'CREATING', 'UPLOADING', 'COMPLETING', 'COMPLETED', 'EXPIRING', 'EXPIRED', 'FAILED',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUploadSessionState(value: unknown): value is UploadSessionState {
  return typeof value === 'string' && uploadSessionStates.some((knownState) => knownState === value);
}

function expectRecord(value: unknown, description: string): Record<string, unknown> {
  if (!isRecord(value)) throw new UploadProtocolError(`${description} must be a JSON object.`);
  return value;
}

function expectString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new UploadProtocolError(`API field ${field} must be a non-empty string.`);
  }
  return value;
}

function expectInteger(value: unknown, field: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || Number(value) < minimum || Number(value) > maximum) {
    throw new UploadProtocolError(`API field ${field} must be an integer between ${minimum} and ${maximum}.`);
  }
  return Number(value);
}

function expectDateTime(value: unknown, field: string): string {
  const dateTime = expectString(value, field);
  if (!Number.isFinite(Date.parse(dateTime))) {
    throw new UploadProtocolError(`API field ${field} must be a valid date-time.`);
  }
  return dateTime;
}

function parseUploadSession(payload: unknown): UploadSession {
  const value = expectRecord(payload, 'Upload session');
  const state = value.state;
  if (!isUploadSessionState(state)) {
    throw new UploadProtocolError('API field state is not a supported upload-session state.');
  }

  const declaredSize = expectInteger(value.declared_size, 'declared_size', 1, MAX_UPLOAD_SIZE_BYTES);
  const partSize = expectInteger(value.part_size, 'part_size', 1, UPLOAD_PART_SIZE_BYTES);
  const partCount = expectInteger(value.part_count, 'part_count', 1, MAX_UPLOAD_PARTS);
  if (partSize !== UPLOAD_PART_SIZE_BYTES || partCount !== Math.ceil(declaredSize / partSize)) {
    throw new UploadProtocolError('API upload-session part geometry is not supported by this client.');
  }

  return {
    video_id: expectString(value.video_id, 'video_id'),
    session_id: expectString(value.session_id, 'session_id'),
    state,
    status_url: expectString(value.status_url, 'status_url'),
    expires_at: expectDateTime(value.expires_at, 'expires_at'),
    declared_size: declaredSize,
    part_size: partSize,
    part_count: partCount,
  };
}

function parseActualPart(payload: unknown): ActualPart {
  const value = expectRecord(payload, 'Upload part');
  if (typeof value.confirmed !== 'boolean') {
    throw new UploadProtocolError('API field confirmed must be a boolean.');
  }
  return {
    part_number: expectInteger(value.part_number, 'part_number', 1, MAX_UPLOAD_PARTS),
    etag: expectString(value.etag, 'etag'),
    size: expectInteger(value.size, 'size', 1, UPLOAD_PART_SIZE_BYTES),
    confirmed: value.confirmed,
  };
}

function parseParts(payload: unknown): UploadPartsResponse {
  const value = expectRecord(payload, 'Upload parts response');
  if (!Array.isArray(value.parts) || !Array.isArray(value.missing_part_numbers)) {
    throw new UploadProtocolError('Upload parts response must contain parts and missing_part_numbers arrays.');
  }
  return {
    parts: value.parts.map(parseActualPart),
    missing_part_numbers: value.missing_part_numbers.map((partNumber) =>
      expectInteger(partNumber, 'missing_part_numbers[]', 1, MAX_UPLOAD_PARTS)),
  };
}

function parsePartUrls(payload: unknown): PartUrlsResponse {
  const value = expectRecord(payload, 'Part URL response');
  if (!Array.isArray(value.parts)) throw new UploadProtocolError('Part URL response must contain a parts array.');
  const parts = value.parts.map((item): PartUrl => {
    const part = expectRecord(item, 'Part URL');
    if (part.method !== 'PUT') throw new UploadProtocolError('Part URL method must be PUT.');
    const url = expectString(part.url, 'url');
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Unsupported protocol');
    } catch {
      throw new UploadProtocolError('API field url must be an absolute HTTP URL.');
    }
    const headers = expectRecord(part.required_headers, 'required_headers');
    const requiredHeaders: Record<string, string> = {};
    for (const [name, headerValue] of Object.entries(headers)) {
      if (typeof headerValue !== 'string') {
        throw new UploadProtocolError('Required part URL headers must contain string values.');
      }
      requiredHeaders[name] = headerValue;
    }
    return {
      part_number: expectInteger(part.part_number, 'part_number', 1, MAX_UPLOAD_PARTS),
      method: 'PUT',
      url,
      required_headers: requiredHeaders,
      expires_at: expectDateTime(part.expires_at, 'expires_at'),
    };
  });
  return { parts };
}

function parseReceipt(payload: unknown): ActualPart {
  const receipt = parseActualPart(payload);
  if (!receipt.confirmed) throw new UploadProtocolError('A reported receipt must be confirmed by storage.');
  return receipt;
}

function parseHeartbeat(payload: unknown): HeartbeatResponse {
  const value = expectRecord(payload, 'Heartbeat response');
  return {
    session_id: expectString(value.session_id, 'session_id'),
    last_activity_at: expectDateTime(value.last_activity_at, 'last_activity_at'),
    expires_at: expectDateTime(value.expires_at, 'expires_at'),
  };
}

function parseVideoStatus(payload: unknown): VideoStatus {
  const value = expectRecord(payload, 'Video status');
  const states = ['UPLOADING', 'QUEUED', 'PROCESSING', 'READY', 'FAILED', 'EXPIRED'];
  if (typeof value.state !== 'string' || !states.includes(value.state)) throw new UploadProtocolError('API field state is not a supported video state.');
  let error: VideoStatus['error'] = null;
  if (value.error !== null) {
    const detail = expectRecord(value.error, 'Video error');
    error = { code: expectString(detail.code, 'error.code'), message: expectString(detail.message, 'error.message') };
  }
  if (typeof value.can_play !== 'boolean') throw new UploadProtocolError('API field can_play must be a boolean.');
  return {
    video_id: expectString(value.video_id, 'video_id'),
    state: value.state as VideoStatus['state'],
    attempt_count: expectInteger(value.attempt_count, 'attempt_count', 0, 3),
    max_attempts: expectInteger(value.max_attempts, 'max_attempts', 1, 3),
    can_play: value.can_play,
    error,
  };
}

async function fetchResponse(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new UploadNetworkError();
  }
}

function responseProblem(status: number, payload: unknown): UploadApiError {
  const problem = isRecord(payload) ? payload : {};
  const code = typeof problem.code === 'string' ? problem.code : 'HTTP_ERROR';
  const message = typeof problem.detail === 'string' ? problem.detail : `Request failed with HTTP ${status}.`;
  const retryable = problem.retryable === true || status === 403 || status === 429 || status >= 500;
  return new UploadApiError(status, code, message, retryable);
}

async function request<T>(
  path: string,
  init: RequestInit,
  parse: PayloadParser<T>,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetchResponse(path, { ...init, ...(signal ? { signal } : {}) });
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    if (!response.ok && (error instanceof SyntaxError || error instanceof TypeError)) {
      payload = null;
    } else if (error instanceof SyntaxError) {
      throw new UploadProtocolError('API response body is not valid JSON.');
    } else if (error instanceof TypeError) {
      throw new UploadNetworkError('The API response body could not be read.');
    } else {
      throw error;
    }
  }
  if (!response.ok) throw responseProblem(response.status, payload);
  return parse(payload);
}

export const uploadApi = {
  createSession(
    idempotencyKey: string,
    payload: CreateUploadSessionRequest,
    signal?: AbortSignal,
  ): Promise<UploadSession> {
    return request(
      '/api/v1/upload-sessions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(payload),
      },
      parseUploadSession,
      signal,
    );
  },
  getSession(sessionId: string, signal?: AbortSignal): Promise<UploadSession> {
    return request(`/api/v1/upload-sessions/${sessionId}`, { method: 'GET' }, parseUploadSession, signal);
  },
  getParts(sessionId: string, signal?: AbortSignal): Promise<UploadPartsResponse> {
    return request(`/api/v1/upload-sessions/${sessionId}/parts`, { method: 'GET' }, parseParts, signal);
  },
  getPartUrls(sessionId: string, partNumbers: number[], signal?: AbortSignal): Promise<PartUrlsResponse> {
    return request(`/api/v1/upload-sessions/${sessionId}/part-urls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ part_numbers: partNumbers }),
    }, parsePartUrls, signal);
  },
  reportReceipt(
    sessionId: string,
    partNumber: number,
    etag: string,
    size: number,
    signal?: AbortSignal,
  ): Promise<ActualPart> {
    return request(`/api/v1/upload-sessions/${sessionId}/parts/${partNumber}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ etag, size }),
    }, parseReceipt, signal);
  },
  heartbeat(sessionId: string, signal?: AbortSignal): Promise<HeartbeatResponse> {
    return request(`/api/v1/upload-sessions/${sessionId}/heartbeat`, { method: 'POST' }, parseHeartbeat, signal);
  },
  completeSession(sessionId: string, signal?: AbortSignal): Promise<UploadSession> {
    return request(`/api/v1/upload-sessions/${sessionId}/complete`, { method: 'POST' }, parseUploadSession, signal);
  },
  getVideoStatus(videoId: string, signal?: AbortSignal): Promise<VideoStatus> {
    return request(`/api/v1/videos/${videoId}`, { method: 'GET' }, parseVideoStatus, signal);
  },
};

export async function putPart(
  url: string,
  bytes: Blob,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<{ etag: string }> {
  const response = await fetchResponse(url, { method: 'PUT', body: bytes, headers, signal });
  if (!response.ok) throw responseProblem(response.status, null);
  const etag = response.headers.get('ETag');
  if (!etag) {
    throw new UploadProtocolError('Storage accepted the part but did not expose its ETag through CORS.', true);
  }
  return { etag };
}
