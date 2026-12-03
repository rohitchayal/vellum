/** Whether this deployment keeps a server copy, and the one place that talks to it. */

type Gate = { enabled: boolean; probed: boolean };
const gate: Gate = { enabled: false, probed: false };
let release: () => void = () => undefined;
const probed = new Promise<void>((resolve) => { release = resolve; });

export function setEnabled(enabled: boolean) {
  gate.enabled = enabled;
  gate.probed = true;
  release();
}
export const remoteEnabled = () => gate.enabled;
/** Resolves once we know whether a server copy exists (or after `ms`). */
export function whenProbed(ms = 20_000): Promise<boolean> {
  if (gate.probed) return Promise.resolve(gate.enabled);
  return Promise.race([probed.then(() => gate.enabled), new Promise<boolean>((resolve) => setTimeout(() => resolve(gate.enabled), ms))]);
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function request(path: string, init: RequestInit & { timeout?: number } = {}): Promise<Response> {
  const { timeout = 60_000, ...rest } = init;
  const response = await fetch(path, { credentials: "same-origin", ...rest, signal: AbortSignal.timeout(timeout) });
  if (response.status === 401) throw new HttpError(401, "Sign in required.");
  return response;
}

const fileUrl = (bookId: string, name: string) => `/api/files/${encodeURIComponent(bookId)}/${encodeURIComponent(name)}`;

export async function downloadFile(bookId: string, name: string): Promise<ArrayBuffer | null> {
  if (!(await whenProbed())) return null;
  try {
    const response = await request(fileUrl(bookId, name), { timeout: 5 * 60_000 });
    if (!response.ok) return null;
    return await response.arrayBuffer();
  } catch {
    return null;
  }
}

export async function uploadFile(bookId: string, name: string, data: ArrayBuffer): Promise<void> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  const sha = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const response = await request(fileUrl(bookId, name), { method: "PUT", body: data, headers: { "content-type": "application/octet-stream", "x-sha256": sha }, timeout: 5 * 60_000 });
  if (!response.ok) throw new HttpError(response.status, `upload failed (${response.status})`);
}

export type RemoteFile = { book_id: string; name: string; sha256: string; size: number };

export async function listRemoteFiles(): Promise<RemoteFile[]> {
  if (!(await whenProbed())) return [];
  try {
    const response = await request("/api/files", { timeout: 15_000 });
    if (!response.ok) return [];
    const body = (await response.json()) as { files?: RemoteFile[] };
    return Array.isArray(body.files) ? body.files : [];
  } catch {
    return [];
  }
}

/** Ask the server to free a removed book's files. It refuses unless the book is already removed there. */
export async function deleteRemoteFiles(bookId: string): Promise<void> {
  const response = await request(`/api/files/${encodeURIComponent(bookId)}`, { method: "DELETE", timeout: 30_000 });
  if (!response.ok && response.status !== 404) throw new HttpError(response.status, `delete failed (${response.status})`);
}
