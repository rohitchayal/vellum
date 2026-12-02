import "./env";
import { join } from "node:path";
import { createBackup, listBackups, prune, restoreBackup, verifyBackup } from "./backup";
import { Store } from "./store";

/**
 * Admin commands, run on the server as the vellum user (see scripts/deploy-contabo.sh and README):
 *   admin.js backup                  gzipped SQLite snapshot + shared blobs into BACKUP_DIR, prune to 14 daily + 8 weekly
 *   admin.js verify <tarball>        unpack to a scratch dir and check integrity and counts
 *   admin.js restore <tarball> <dir> unpack into an empty directory (then swap it in by hand; see README)
 *   admin.js new-epoch               after a restore: tells every device to push what it holds again
 *   admin.js counts                  what the store holds
 *   admin.js purge-book <id>         hard-delete one book's records and files (takes a backup first)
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
  case "purge-book": {
    if (!a) fail("usage: purge-book <book id>");
    const made = createBackup(data, backups);
    const store = new Store(data);
    console.log(JSON.stringify({ before: store.counts(), backup: made.path, purged: store.purgeBook(a), after: store.counts() }));
    store.close();
    break;
  }
  default:
    fail("usage: admin.js backup | verify <tarball> | restore <tarball> <dir> | new-epoch | counts | purge-book <id>");
}
