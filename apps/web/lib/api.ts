export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');

export const UNAUTHORIZED_EVENT = 'vl:unauthorized';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ErrorPayload {
  error?: { code?: string; message?: string; details?: unknown };
}

function toApiError(status: number, payload: unknown): ApiError {
  const error = (payload as ErrorPayload | null)?.error;
  return new ApiError(
    status,
    error?.code ?? 'UNKNOWN',
    error?.message ?? (status === 0 ? 'Cannot reach the server. Is the API running?' : 'Something went wrong. Please try again.'),
    error?.details,
  );
}

function notifyUnauthorized(path: string) {
  // Wrong credentials on the auth endpoints are not an expired session.
  if (typeof window !== 'undefined' && !path.startsWith('/api/auth/login') && !path.startsWith('/api/auth/signup')) {
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }
}

export async function errorFromResponse(response: Response, path = ''): Promise<ApiError> {
  const payload = await response.json().catch(() => null);
  if (response.status === 401) notifyUnauthorized(path);
  return toApiError(response.status, payload);
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

/** JSON request against the API. The session travels in an httpOnly cookie. */
export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method: options.method ?? 'GET',
      credentials: 'include',
      headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
      cache: 'no-store',
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw toApiError(0, null);
  }
  if (!response.ok) throw await errorFromResponse(response, path);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** Multipart upload with progress events (fetch cannot report upload progress). */
export function uploadWithProgress<T>(path: string, form: FormData, onProgress?: (percent: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_URL}${path}`);
    xhr.withCredentials = true;
    xhr.responseType = 'json';
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.response as T);
        return;
      }
      if (xhr.status === 401) notifyUnauthorized(path);
      reject(toApiError(xhr.status, xhr.response));
    };
    xhr.onerror = () => reject(toApiError(0, null));
    xhr.onabort = () => reject(new DOMException('Upload aborted', 'AbortError'));
    xhr.send(form);
  });
}

export function documentFileUrl(documentId: string, options: { versionId?: string; page?: number | null; isPdf?: boolean } = {}) {
  const query = options.versionId ? `?versionId=${encodeURIComponent(options.versionId)}` : '';
  const hash = options.isPdf && options.page ? `#page=${options.page}` : '';
  return `${API_URL}/api/documents/${encodeURIComponent(documentId)}/file${query}${hash}`;
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Please try again.');
