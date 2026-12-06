import type { ParsedBook } from "./formats/epub/parse";

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();

function client(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./workers/epub.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const job = pending.get(event.data.id);
      if (!job) return;
      pending.delete(event.data.id);
      if (event.data.ok) job.resolve(event.data.result);
      else job.reject(new Error(event.data.error || "Failed."));
    };
  }
  return worker;
}

function call<T>(type: string, payload: Record<string, unknown>, transfer?: Transferable[]): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    client().postMessage({ id, type, ...payload }, transfer || []);
  });
}

export type ParseResult = Omit<ParsedBook, "cover"> & { cover?: { mime: string; bytes: Uint8Array } };

export function parseBuffer(buffer: ArrayBuffer): Promise<ParseResult> {
  const copy = buffer.slice(0);
  return call<ParseResult>("parse", { buffer: copy }, [copy]);
}

/** Opens the book's files for reading; answers with the contents as the file gives it now. */
export function openBuffer(bookId: string, buffer: ArrayBuffer): Promise<{ toc: ParsedBook["toc"] } | undefined> {
  const copy = buffer.slice(0);
  return call<{ toc: ParsedBook["toc"] } | boolean>("open", { bookId, buffer: copy }, [copy]).then((result) => (typeof result === "object" ? result : undefined));
}

export function readText(bookId: string, path: string): Promise<string> {
  return call<string>("read", { bookId, path, as: "text" });
}

export function readBytes(bookId: string, path: string): Promise<Uint8Array> {
  return call<Uint8Array>("read", { bookId, path, as: "bytes" });
}
