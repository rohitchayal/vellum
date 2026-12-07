import { strToU8, zipSync } from "fflate";
import { useState } from "react";
import { fileName, groupBySource, sourceMarkdown, vaultMarkdownFiles } from "../../shared/vault";
import { EmailToVellum } from "./EmailToVellum";
import { DataSection } from "../sync/DataSection";
import { SyncStatus } from "../sync/SyncStatus";
import { listAllHighlights, type BookRecord } from "../storage/db";
import { APP_VERSION } from "../version";

/** Export every Vault card as Markdown: one file for one source, else a zip with a page per source. */
export async function exportVaultMarkdown(books: BookRecord[]): Promise<boolean> {
  const items = await listAllHighlights();
  if (!items.length) return false;
  const titles = new Map(books.map((book) => [book.id, { title: book.title, author: book.author, kind: book.kind || "book", url: book.url }] as const));
  const sources = groupBySource(items, titles);
  const origin = window.location.origin;
  if (sources.length === 1) {
    download(fileName(sources[0].title), new Blob([sourceMarkdown(sources[0], origin)], { type: "text/markdown" }));
    return true;
  }
  const files = vaultMarkdownFiles(sources, origin);
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [`pages/${name}`, strToU8(text)])));
  download("vellum-vault.zip", new Blob([zip.slice().buffer], { type: "application/zip" }));
  return true;
}

export function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Things you set up once: backup and sync, the iPhone Shortcut, and exporting the Vault. */
export function SettingsPage({ books, onShortcut }: { books: BookRecord[]; onShortcut: () => void }) {
  const [note, setNote] = useState("");
  return (
    <div className="app settings-page" data-testid="settings-page">
      <header className="bar">
        <div>
          <h1 className="brand">Settings</h1>
          <div className="count">Backup, sync and sharing <SyncStatus /></div>
        </div>
      </header>
      <div className="settings-body">
        <section className="settings-card">
          <h2>Backup and sync</h2>
          <DataSection />
        </section>
        <section className="settings-card">
          <h2>iPhone Shortcut</h2>
          <p className="settings-text">Save links, text and photos to the Vault from the Share Sheet of any app.</p>
          <button type="button" className="settings-action" data-testid="settings-shortcut" onClick={onShortcut}>Set up the iPhone Shortcut</button>
        </section>
        <EmailToVellum />
        <section className="settings-card">
          <h2>Export</h2>
          <p className="settings-text">Every passage, comment and answer as Markdown files (one per book or article).</p>
          <button type="button" className="settings-action" data-testid="settings-export" onClick={() => void exportVaultMarkdown(books).then((done) => setNote(done ? "Exported." : "The Vault is empty, so there is nothing to export yet."))}>Export Markdown</button>
          {note ? <p className="settings-text" role="status">{note}</p> : null}
        </section>
        <p className="settings-version" data-testid="app-version">Version {APP_VERSION}</p>
      </div>
    </div>
  );
}
