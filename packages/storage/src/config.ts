export interface StorageConfig {
  internalEndpoint: string;
  browserEndpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  requestTimeoutMs: number;
  corsOrigins: string[];
}

function endpoint(name: string, value: string | undefined, fallback: string): string {
  const candidate = value ?? fallback;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new TypeError(`${name} must be an absolute HTTP(S) URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError(`${name} must use HTTP or HTTPS.`);
  }
  return url.toString().replace(/\/$/, '');
}

export function loadStorageConfig(environment: NodeJS.ProcessEnv = process.env): StorageConfig {
  const requestTimeoutMs = Number(environment.S3_REQUEST_TIMEOUT_MS ?? 30_000);
  if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1_000 || requestTimeoutMs > 120_000) {
    throw new TypeError('S3_REQUEST_TIMEOUT_MS must be between 1000 and 120000 milliseconds.');
  }
  return {
    internalEndpoint: endpoint('S3_INTERNAL_ENDPOINT', environment.S3_INTERNAL_ENDPOINT, 'http://127.0.0.1:8334'),
    browserEndpoint: endpoint('S3_BROWSER_ENDPOINT', environment.S3_BROWSER_ENDPOINT, 'http://127.0.0.1:8334'),
    bucket: environment.S3_BUCKET ?? 'video-streaming',
    accessKeyId: environment.S3_ACCESS_KEY ?? 'local-dev-access',
    secretAccessKey: environment.S3_SECRET_KEY ?? 'local-dev-secret-change-me',
    requestTimeoutMs,
    corsOrigins: (environment.S3_CORS_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173,http://127.0.0.1:5173,http://localhost:3100,http://127.0.0.1:3100')
      .split(',').map((origin) => origin.trim()).filter(Boolean),
  };
}
