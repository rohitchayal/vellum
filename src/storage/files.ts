import { DEMO, DEMO_FILES } from "../demo/demo";
import { deleteBlobsOf, getBlob, putBlob, queueFile } from "./db";
import { downloadFile, remoteEnabled, whenProbed } from "../sync/remote";

// Safari / iOS WebKit exposes OPFS getDirectory() and getFileHandle({ create: true }),
// which creates a 0-byte file, and THEN throws because createWritable() is not implemented
// on the main thread. Detect support up front so we never leave 0-byte OPFS files behind.
const canWriteOpfs =
  typeof FileSystemFileHandle !== "undefined" &&
  typeof FileSystemFileHandle.prototype.createWritable === "function";

async function directory() {
  if (!navigator.storage?.getDirectory) throw new Error("no opfs");
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DEMO ? DEMO_FILES : "books", { create: true });
}

async function writeLocal(id: string, name: string, data: ArrayBuffer): Promise<void> {
  if (canWriteOpfs) {
    try {
      const dir = await directory();
      const book = await dir.getDirectoryHandle(id, { create: true });
      const handle = await book.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(data);
      await writable.close();
      return;
    } catch { /* fall through to IndexedDB blob store */ }
  }
  await putBlob(`${id}/${name}`, data);
}

async function readLocal(id: string, name: string): Promise<ArrayBuffer | null> {
  if (canWriteOpfs) {
    try {
      const dir = await directory();
      const book = await dir.getDirectoryHandle(id);
      const handle = await book.getFileHandle(name);
      const file = await handle.getFile();
      const buf = await file.arrayBuffer();
      if (buf.byteLength > 0) return buf;
    } catch { /* fall through to IndexedDB blob store */ }
  }
  return (await getBlob(`${id}/${name}`)) || null;
}

/** Keep a file on this device and queue it for the server. */
export async function saveBytes(id: string, name: string, data: ArrayBuffer): Promise<void> {
  await writeLocal(id, name, data);
  await queueFile(id, name);
}

/** The file from this device; if it is not here (another device added the book, or the browser cleared it), from the server, then kept here. */
export async function loadBytes(id: string, name: string): Promise<ArrayBuffer | null> {
  const local = await readLocal(id, name);
  if (local) return local;
  if (!(await whenProbed(20_000))) return null;
  const remote = await downloadFile(id, name);
  if (remote) await writeLocal(id, name, remote);
  return remote;
}

/** Only what is on this device, no download. */
export async function loadLocalBytes(id: string, name: string): Promise<ArrayBuffer | null> {
  return readLocal(id, name);
}

export async function hasLocalBytes(id: string, name: string): Promise<boolean> {
  if (canWriteOpfs) {
    try {
      const dir = await directory();
      const book = await dir.getDirectoryHandle(id);
      const handle = await book.getFileHandle(name);
      const file = await handle.getFile();
      if (file.size > 0) return true;
    } catch { /* fall through to IndexedDB blob store */ }
  }
  const blob = await getBlob(`${id}/${name}`);
  return Boolean(blob && blob.byteLength > 0);
}

export { remoteEnabled };

/** Delete a book's files from this device (not the server). Quiet when there is nothing to delete. */
export async function removeLocalFiles(id: string): Promise<void> {
  try {
    const dir = await directory();
    await dir.removeEntry(id, { recursive: true });
  } catch { /* nothing stored there */ }
  await deleteBlobsOf(id).catch(() => undefined);
}
