export interface User {
  id: number;
  username: string;
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
}

export interface Doc {
  id: string;
  name: string;
  folderId: string | null;
  size: number;
  createdAt: number;
  deletedAt: number | null;
  page: number | null;
  top: number | null;
  pageCount: number | null;
  readAt: number | null;
}

export interface LibraryData {
  folders: Folder[];
  documents: Doc[];
}

export interface UploadResult {
  document: Doc;
  duplicate: boolean;
  restored: boolean;
}

export class ApiError extends Error {
  /** 0 = sem conexão com o servidor. */
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const OFFLINE = 'Sem conexão com o servidor.';
export const SESSION_LOST = 'sessao-encerrada';

function failure(status: number, body: { error?: string } | null, url: string): ApiError {
  if (status === 401 && !url.startsWith('/api/auth/') && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SESSION_LOST));
  }
  return new ApiError(status, body?.error ?? `O servidor respondeu com erro ${status}.`);
}

export async function api<T = { ok: true }>(
  method: string,
  url: string,
  body?: unknown,
  options: { keepalive?: boolean } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...options,
    });
  } catch {
    throw new ApiError(0, OFFLINE);
  }
  const json = await response.json().catch(() => null);
  if (!response.ok) throw failure(response.status, json, url);
  return json as T;
}

/** XMLHttpRequest, porque o fetch não informa o progresso do envio. */
export function uploadPdf(file: File, folderId: string | null, onProgress: (ratio: number) => void): Promise<UploadResult> {
  const params = new URLSearchParams({ name: file.name });
  if (folderId) params.set('folderId', folderId);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/documents?${params}`);
    xhr.setRequestHeader('Content-Type', 'application/pdf');
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onerror = () => reject(new ApiError(0, OFFLINE));
    xhr.onload = () =>
      xhr.status === 200 ? resolve(xhr.response) : reject(failure(xhr.status, xhr.response, '/api/documents'));
    xhr.send(file);
  });
}

export const fileUrl = (doc: Doc) => `/api/documents/${doc.id}/file`;

/** Limites informados pelo servidor. */
export const limits = { maxUploadBytes: 500 * 1048576 };
