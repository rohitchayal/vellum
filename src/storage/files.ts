import { DEMO, DEMO_FILES } from "../demo/demo";
import { deleteBlobsOf, getBlob, putBlob, queueFile } from "./db";
import { downloadFile, remoteEnabled, whenProbed } from "../sync/remote";

async function directory() {
  if (!navigator.storage?.getDirectory) throw new Error("no opfs");
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DEMO ? DEMO_FILES : "books", { create: true });
}

async function writeLocal(id: string, name: string, data: ArrayBuffer): Promise<void> {
  try {
    const dir = await directory();
    const book = await dir.getDirectoryHandle(id, { create: true });
    const handle = await book.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(data);
    await writable.close();
  } catch {
    await putBlob(`${id}/${name}`, data);
  }
}

async function readLocal(id: string, name: string): Promise<ArrayBuffer | null> {
  try {
    const dir = await directory();
    const book = await dir.getDirectoryHandle(id);
    const handle = await book.getFileHandle(name);
    const file = await handle.getFile();
    return await file.arrayBuffer();
  } catch {
    return (await getBlob(`${id}/${name}`)) || null;
  }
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
  try {
    const dir = await directory();
    const book = await dir.getDirectoryHandle(id);
    await book.getFileHandle(name);
    return true;
  } catch {
    return Boolean(await getBlob(`${id}/${name}`));
  }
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
