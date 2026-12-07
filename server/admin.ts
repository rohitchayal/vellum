import "./env";
import { join } from "node:path";
import { createBackup, listBackups, prune, restoreBackup, verifyBackup } from "./backup";
import { Store } from "./store";
import { addWaitingBook } from "./books";
import { appleBook } from "./capture";

/**
 * Admin commands, run on the server as the vellum user (see scripts/deploy-contabo.sh and README):
 *   admin.js backup                  gzipped SQLite snapshot + shared blobs into BACKUP_DIR, prune to 14 daily + 8 weekly
 *   admin.js verify <tarball>        unpack to a scratch dir and check integrity and counts
 *   admin.js restore <tarball> <dir> unpack into an empty directory (then swap it in by hand; see README)
 *   admin.js new-epoch               after a restore: tells every device to push what it holds again
 *   admin.js counts                  what the store holds
 *   admin.js convert-idea <card id>  turn an Inbox idea that is really a book's title and authors (Apple Books share) into a Library entry
 *                                    with no file yet, and move the idea to the Bin if it is not there yet (takes a backup first)
 *   admin.js delete-book <id>        tombstone one book the way the app does, so devices pull the removal (takes a backup first)
 *   admin.js purge-book <id>         hard-delete one book's records and files (takes a backup first; does not sync to devices)
 */
const data = process.env.VELLUM_DATA_DIR || "/var/lib/vellum";
const backups = process.env.VELLUM_BACKUP_DIR || join(data, "backups");
const [command, a, b] = process.argv.slice(2);

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

switch (command) {
  case "backup": {
    const made = createBackup(data, backups);
    const removed = prune(backups, data);
    console.log(JSON.stringify({ backup: made.path, bytes: made.bytes, counts: made.manifest.counts, pruned: removed.length, kept: listBackups(backups).length }));
    break;
  }
  case "verify": {
    if (!a) fail("usage: verify <tarball>");
    console.log(JSON.stringify(verifyBackup(a)));
    break;
  }
  case "restore": {
    if (!a || !b) fail("usage: restore <tarball> <empty-dir>");
    console.log(JSON.stringify(restoreBackup(a, b)));
    break;
  }
  case "new-epoch": {
    const store = new Store(data);
    console.log(JSON.stringify({ epoch: store.newEpoch() }));
    store.close();
    break;
  }
  case "counts": {
    const store = new Store(data);
    console.log(JSON.stringify(store.counts()));
    store.close();
    break;
  }
  case "convert-idea": {
    if (!a) fail("usage: convert-idea <inbox card id>");
    const made = createBackup(data, backups);
    const store = new Store(data);
    const row = store.db.prepare("SELECT f FROM records WHERE kind = 'highlight' AND id = ?").get(a) as { f: string } | undefined;
    if (!row) fail("no such card");
    const f = JSON.parse(row.f) as Record<string, [unknown, number]>;
    const binned = f.deleted?.[0] === true; // already in the Bin: still make the entry, leave the card where it is
    if (f.kind?.[0] !== "idea" || typeof f.text?.[0] !== "string") fail("that card is not an idea");
    const book = await appleBook(null, f.text[0]);
    if (!book) fail("that idea is not a book title and authors that a lookup confirms");
    const entry = await addWaitingBook(store, book);
    const now = Date.now();
    if (!binned) store.apply([{ kind: "highlight", id: a, f: { deleted: [true, now], deletedAt: [now, now], updatedAt: [now, now] } }], now);
    console.log(JSON.stringify({ backup: made.path, book: { id: entry.id, title: entry.title, author: entry.author, existed: entry.existed }, binned: a, alreadyBinned: binned, counts: store.counts() }));
    store.close();
    break;
  }
  case "delete-book": {
    if (!a) fail("usage: delete-book <book id>");
    const made = createBackup(data, backups);
    const store = new Store(data);
    const row = store.db.prepare("SELECT f FROM records WHERE kind = 'book' AND id = ?").get(a) as { f: string } | undefined;
    if (!row) fail("no such book");
    const fields = JSON.parse(row.f) as Record<string, [unknown, number]>;
    const live = (db: Store) => {
      const rows = db.db.prepare("SELECT f FROM records WHERE kind = 'book'").all() as { f: string }[];
      return rows.filter((item) => (JSON.parse(item.f) as Record<string, [unknown, number]>).deleted?.[0] !== true).length;
    };
    const before = { ...store.counts(), liveBooks: live(store) };
    if (fields.deleted?.[0] === true) {
      console.log(JSON.stringify({ backup: made.path, alreadyDeleted: true, id: a, title: fields.title?.[0], url: fields.url?.[0], before, after: before }));
      store.close();
      break;
    }
    const now = Date.now();
    // Same tombstone the app writes on delete: devices pull it and drop the entry. Do not remove files here —
    // a device that has not yet pulled the tombstone would re-upload them.
    store.apply([{ kind: "book", id: a, f: { deleted: [true, now], deletedAt: [now, now], spine: [[], now], toc: [[], now], locator: [null, now], read: [null, now] } }], now);
    const afterRow = store.db.prepare("SELECT f FROM records WHERE kind = 'book' AND id = ?").get(a) as { f: string };
    const afterFields = JSON.parse(afterRow.f) as Record<string, [unknown, number]>;
    console.log(JSON.stringify({
      backup: made.path,
      id: a,
      title: fields.title?.[0],
      url: fields.url?.[0],
      deleted: afterFields.deleted?.[0] === true,
      before,
      after: { ...store.counts(), liveBooks: live(store) },
    }));
    store.close();
    break;
  }
  case "purge-book": {
    if (!a) fail("usage: purge-book <book id>");
    const made = createBackup(data, backups);
    const store = new Store(data);
    console.log(JSON.stringify({ before: store.counts(), backup: made.path, purged: store.purgeBook(a), after: store.counts() }));
    store.close();
    break;
  }
  default:
    fail("usage: admin.js backup | verify <tarball> | restore <tarball> <dir> | new-epoch | counts | delete-book <id> | purge-book <id>");
}
