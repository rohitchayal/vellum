import { useRef, useState } from "react";
import { exportVault, importVault, readImportFile } from "../vault/exportVault";
import { describe, useSyncInfo } from "./SyncStatus";
import { syncNow } from "./engine";
import { useStorageInfo } from "./persist";

function megabytes(bytes?: number) {
  if (bytes === undefined) return "";
  return bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1e6).toFixed(1)} MB`;
}

/** Where your data lives: the server copy, this device's storage, and a one-tap export and import. */
export function DataSection() {
  const sync = useSyncInfo();
  const storage = useStorageInfo(true);
  const { state, label } = describe(sync);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function doExport() {
    setBusy("export");
    setNote("");
    try {
      const done = await exportVault();
      setNote(`Exported ${done.entries} passage${done.entries === 1 ? "" : "s"} on ${done.pages} page${done.pages === 1 ? "" : "s"}${done.images ? `, ${done.images} handwritten` : ""}.`);
    } catch (error) {
      setNote(error instanceof Error ? error.message : "The export failed.");
    }
    setBusy("");
  }

  async function doImport(file: File) {
    setBusy("import");
    setNote("");
    try {
      const done = await importVault(await readImportFile(file));
      setNote(`Restored ${done.restored} passage${done.restored === 1 ? "" : "s"}${done.updated ? `, updated ${done.updated}` : ""}${done.books ? `, ${done.books} book${done.books === 1 ? "" : "s"}` : ""}; ${done.skipped} already here.`);
    } catch (error) {
      setNote(error instanceof Error ? error.message : "That file could not be read.");
    }
    setBusy("");
  }

  return (
    <section className="data" aria-label="Your data" data-testid="data-section">
      <div className="data-row" data-testid="sync-row">
        <span className="data-k">Server copy</span>
        <span className={`data-v sync-${state}`} data-testid="sync-label">{state === "off" ? "Not set up here" : label}</span>
        {state !== "off" ? <button type="button" className="quiet" onClick={() => void syncNow()} data-testid="sync-now">Sync now</button> : null}
      </div>
      <div className="data-row" data-testid="persist-row">
        <span className="data-k">This device</span>
        <span className="data-v" data-testid="persist-label" data-persisted={String(storage?.persisted)}>
          {!storage ? "Checking…" : !storage.supported ? "Storage status unavailable" : storage.persisted ? `Protected from clearing${storage.usage ? ` · ${megabytes(storage.usage)}` : ""}` : `Browser may clear it when space is low${state === "off" ? "" : " (the server copy is safe)"}`}
        </span>
      </div>
      <div className="data-actions">
        <button type="button" className="btn" onClick={() => void doExport()} disabled={Boolean(busy)} data-testid="export-vault">{busy === "export" ? "Exporting…" : "Export Vault"}</button>
        <button type="button" className="btn" onClick={() => input.current?.click()} disabled={Boolean(busy)} data-testid="import-vault">{busy === "import" ? "Restoring…" : "Import"}</button>
        <input ref={input} hidden type="file" accept=".json,.zip,application/json,application/zip" data-testid="import-file" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void doImport(file); }} />
      </div>
      {note ? <p className="data-note" role="status" data-testid="data-note">{note}</p> : null}
    </section>
  );
}
