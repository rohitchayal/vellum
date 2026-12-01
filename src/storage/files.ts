import { getBlob, putBlob } from "./db";

async function directory() {
  if (!navigator.storage?.getDirectory) throw new Error("no opfs");
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("books", { create: true });
}

export async function saveBytes(id: string, name: string, data: ArrayBuffer): Promise<void> {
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

export async function loadBytes(id: string, name: string): Promise<ArrayBuffer | null> {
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
