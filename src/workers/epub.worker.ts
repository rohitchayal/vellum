import { strFromU8 } from "fflate";
import { parseEpubBytes, readFile, type ParsedBook } from "../formats/epub/parse";

type Store = Map<string, Uint8Array>;
const openBooks = new Map<string, Store>();

type Message = { id: number; type: string; bookId?: string; buffer?: ArrayBuffer; path?: string; as?: "text" | "bytes" };

self.onmessage = (event: MessageEvent<Message>) => {
  const message = event.data;
  try {
    if (message.type === "parse") {
      const { book } = parseEpubBytes(new Uint8Array(message.buffer!), { strict: true });
      const cover = book.cover ? { mime: book.cover.mime, bytes: book.cover.bytes } : undefined;
      const result: Omit<ParsedBook, "cover"> & { cover?: { mime: string; bytes: Uint8Array } } = { ...book, cover };
      post(message.id, true, result);
      return;
    }
    if (message.type === "open") {
      const { book, files } = parseEpubBytes(new Uint8Array(message.buffer!));
      openBooks.set(message.bookId!, files);
      post(message.id, true, { toc: book.toc });
      return;
    }
    if (message.type === "read") {
      const files = openBooks.get(message.bookId!);
      if (!files) throw new Error("Book is not open.");
      const bytes = readFile(files, message.path!);
      if (!bytes) throw new Error("Missing file.");
      if (message.as === "bytes") post(message.id, true, bytes);
      else post(message.id, true, strFromU8(bytes));
      return;
    }
    throw new Error("Unknown request.");
  } catch (error) {
    post(message.id, false, error instanceof Error ? error.message : "Failed.");
  }
};

function post(id: number, ok: boolean, result: unknown) {
  self.postMessage({ id, ok, result: ok ? result : undefined, error: ok ? undefined : result });
}
