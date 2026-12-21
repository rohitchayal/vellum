import { DEMO, demoRoute } from "../demo/demo";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Sheet, dragToDismiss } from "./sheet";
import { isIPad } from "../device";
import { InboxComposer } from "../vault/Inbox";
import type { Highlight } from "../storage/db";

/** Which navigation the iPad gets: always the slim rail (icons and labels), never the wide sidebar. */
export type PadNav = "sidebar" | "rail" | null;

export function navFor(width: number, ipad = isIPad()): PadNav {
  if (!ipad || width < 700) return null; // iPhone, laptop, and a narrow Split View window keep their own layout
  return "rail"; // iPad always gets the slim rail, portrait or landscape (Rohit, 19 Dec)
}

export function usePadNav(): PadNav {
  const [nav, setNav] = useState<PadNav>(() => navFor(window.innerWidth));
  useEffect(() => {
    const on = () => setNav(navFor(window.innerWidth));
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return nav;
}

/** A phone-sized window (iPhone, or a narrow laptop window): the floating + is the only way into capture. */
export function usePhoneLayout(): boolean {
  const query = "(max-width: 699px)";
  const [phone, setPhone] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const on = () => setPhone(media.matches);
    media.addEventListener("change", on);
    return () => media.removeEventListener("change", on);
  }, []);
  return phone;
}

export type NavPlace = "library" | "vault" | "inbox" | "settings" | "other";

const ICONS: Record<Exclude<NavPlace, "other">, ReactNode> = {
  library: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H9v16H5.5A1.5 1.5 0 0 1 4 18.5zM9 4h3.5A1.5 1.5 0 0 1 14 5.5V20H9zM15 6.2l2.9-.8a1.5 1.5 0 0 1 1.8 1l3 11.1a1.5 1.5 0 0 1-1 1.8l-2.9.8" /></svg>,
  vault: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h10a1.5 1.5 0 0 1 1.5 1.5v15.5L12 16.6l-6.5 3.9V5A1.5 1.5 0 0 1 7 3.5z" /></svg>,
  inbox: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 13.5 6 5.5h12l2.5 8v5A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5zM3.5 13.5H8.5l1.2 2.5h4.6l1.2-2.5h5" /></svg>,
  settings: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" /></svg>,
};

const ITEMS: { id: Exclude<NavPlace, "other">; label: string; path: string }[] = [
  { id: "library", label: "Library", path: "/" },
  { id: "inbox", label: "Inbox", path: "/inbox" },
  { id: "vault", label: "Vault", path: "/vault" },
  { id: "settings", label: "Settings", path: "/settings" },
];

/** The iPad sidebar (landscape) or rail (portrait): + Capture on top, then the places. */
/** Laptop sidebar: Library, Inbox, Vault, Settings (the same three places on every device). Search lives in the Vault. */
export const LAPTOP_ITEMS: { id: Exclude<NavPlace, "other">; label: string; path: string }[] = [
  { id: "library", label: "Library", path: "/" },
  { id: "inbox", label: "Inbox", path: "/inbox" },
  { id: "vault", label: "Vault", path: "/vault" },
  { id: "settings", label: "Settings", path: "/settings" },
];

export function SideNav({ mode, active, go, onCapture, items = ITEMS }: { mode: "sidebar" | "rail"; active: NavPlace; go: (path: string) => void; onCapture: () => void; items?: { id: Exclude<NavPlace, "other">; label: string; path: string }[] }) {
  return (
    <nav className={`side-nav ${mode}`} aria-label="Vellum" data-testid="side-nav">
      {mode === "sidebar" ? <div className="side-brand"><img src="/icon-192.png" width="30" height="30" alt="" /><span>Vellum</span></div> : null}
      <button type="button" className="side-capture" data-testid="capture-open" onClick={onCapture}>
        <span aria-hidden="true" className="side-capture-plus">+</span>
        <span>Capture</span>
      </button>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" className={active === item.id ? "side-item on" : "side-item"} aria-current={active === item.id ? "page" : undefined} data-testid={`nav-${item.id}`} onClick={() => go(item.path)}>
              {ICONS[item.id]}
              <span>{item.label}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Hide the floating + while a field is focused or a sheet is open, so it never covers Save, Export or the keyboard. */
export function useHideFab(): boolean {
  const [hide, setHide] = useState(false);
  useEffect(() => {
    const check = () => {
      const el = document.activeElement as HTMLElement | null;
      const type = (el?.getAttribute("type") || "text").toLowerCase();
      const field = !!el && (
        el.tagName === "TEXTAREA" ||
        el.tagName === "SELECT" ||
        (el.tagName === "INPUT" && !["button", "submit", "checkbox", "radio", "file", "hidden", "reset", "range", "color"].includes(type)) ||
        el.isContentEditable
      );
      const lock = document.documentElement.classList.contains("keyboard-open")
        || document.documentElement.classList.contains("sheet-stacked")
        || document.documentElement.classList.contains("scroll-locked");
      setHide(Boolean(field || lock));
    };
    const later = () => { window.setTimeout(check, 0); };
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", later);
    const mo = new MutationObserver(later);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    check();
    return () => {
      document.removeEventListener("focusin", check);
      document.removeEventListener("focusout", later);
      mo.disconnect();
    };
  }, []);
  return hide;
}

const TABS: { id: "library" | "inbox" | "vault"; label: string; path: string }[] = [
  { id: "library", label: "Library", path: "/" },
  { id: "inbox", label: "Inbox", path: "/inbox" },
  { id: "vault", label: "Vault", path: "/vault" },
];

/**
 * iPhone navigation (iOS 26 style): a floating tab bar with Library and Vault, and the create
 * button beside it rather than a Material FAB. It is not drawn while reading, typing or in a sheet.
 */
export function TabBar({ active, go, onCapture }: { active: NavPlace; go: (path: string) => void; onCapture: () => void }) {
  const current = active === "settings" || active === "other" ? "library" : active;
  return (
    <div className="tab-dock" data-testid="tab-bar">
      <nav className="tab-bar" aria-label="Vellum">
        {TABS.map((tab) => (
          <button key={tab.id} type="button" className={current === tab.id ? "tab on" : "tab"} aria-current={current === tab.id ? "page" : undefined} data-testid={`nav-${tab.id}`} onClick={() => go(tab.path)}>
            {ICONS[tab.id]}
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>
      <button type="button" className="tab-create" data-testid="capture-open" aria-label="New capture" title="New capture" onClick={onCapture}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      </button>
    </div>
  );
}

/** The floating + (only used if a layout has no sidebar or tab bar). */
export function CaptureButton({ onCapture }: { onCapture: () => void }) {
  return (
    <button type="button" className="capture-fab" data-testid="capture-open" aria-label="New capture" title="New capture" onClick={onCapture}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
    </button>
  );
}

/** One capture sheet for every way in: Paste or write, Voice, Photo. Kept cards go to the Vault Inbox. */
export function CaptureSheet({ onClose, onAdded, onKept, onRead, onPages, onSaveArticle }: { onClose: () => void; onPages: (files: File[]) => void; onAdded: (card: Highlight) => void; onKept: (card: Highlight, message: string) => void; onRead: (card: Highlight) => void; onSaveArticle: (url: string) => Promise<string> }) {
  const close = useRef<(() => void) | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    card.current = document.querySelector<HTMLDivElement>(".capture-panel");
    card.current?.querySelector<HTMLElement>("button:not(.vsheet-round)")?.focus({ preventScroll: true });
  }, []);
  const sheet = {
    close: () => close.current?.(),
    drag: (event: React.PointerEvent<HTMLElement>) => dragToDismiss(event, event.currentTarget.closest<HTMLElement>(".vsheet"), () => close.current?.()),
  };
  return (
    <Sheet onClose={onClose} label="New capture" testId="capture-sheet" className="capture-panel" closeRef={close}>
      <InboxComposer variant="big" sheet={sheet} onAdded={onAdded} onKept={(card, message) => { onKept(card, message); onClose(); }} onRead={(card) => { onClose(); onRead(card); }} onPages={(files) => { onClose(); onPages(files); }} onSaveArticle={onSaveArticle} />
    </Sheet>
  );
}


function typingInField() {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const type = (el.getAttribute("type") || "text").toLowerCase();
  return el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable
    || (el.tagName === "INPUT" && !["button", "submit", "checkbox", "radio", "file", "hidden", "reset", "range", "color"].includes(type));
}

type PaletteAction = { id: string; label: string; hint?: string; run: () => void };

/** ⌘K on a laptop: jump, capture, or open Settings. Escape or a click outside closes it. */
export function CommandPalette({ open, onClose, go, onCapture }: { open: boolean; onClose: () => void; go: (path: string) => void; onCapture: () => void }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const actions: PaletteAction[] = [
    { id: "capture", label: "New capture", hint: "N", run: onCapture },
    { id: "search", label: "Search the Vault", hint: "/", run: () => go("/vault?search=1") },
    { id: "library", label: "Library", run: () => go("/") },
    { id: "vault", label: "Vault", run: () => go("/vault") },
    { id: "settings", label: "Settings", run: () => go("/settings") },
    { id: "backup", label: "Backup and sync", run: () => go("/settings") },
  ];
  const list = actions.filter((a) => !q.trim() || a.label.toLowerCase().includes(q.trim().toLowerCase()));
  useEffect(() => { if (open) { setQ(""); setActive(0); field.current?.focus(); } }, [open]);
  useEffect(() => { setActive(0); }, [q]);
  if (!open) return null;
  const run = (action?: PaletteAction) => { if (!action) return; onClose(); action.run(); };
  return (
    <div className="palette-root" data-testid="command-palette">
      <div className="palette-backdrop" onPointerDown={onClose} />
      <div className="palette" role="dialog" aria-label="Command palette" aria-modal="true">
        <input ref={field} className="palette-field" data-testid="palette-field" value={q} placeholder="Search commands…" aria-label="Search commands" autoComplete="off" spellCheck={false}
          onChange={(event) => setQ(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") { event.preventDefault(); onClose(); }
            if (event.key === "ArrowDown") { event.preventDefault(); setActive((n) => Math.min(list.length - 1, n + 1)); }
            if (event.key === "ArrowUp") { event.preventDefault(); setActive((n) => Math.max(0, n - 1)); }
            if (event.key === "Enter") { event.preventDefault(); run(list[active]); }
          }} />
        <ul className="palette-list">
          {list.map((action, index) => (
            <li key={action.id}>
              <button type="button" className={index === active ? "palette-item on" : "palette-item"} data-testid="palette-item" onMouseEnter={() => setActive(index)} onClick={() => run(action)}>
                <span>{action.label}</span>
                {action.hint ? <kbd>{action.hint}</kbd> : null}
              </button>
            </li>
          ))}
          {list.length === 0 ? <li className="palette-empty">Nothing matches</li> : null}
        </ul>
      </div>
    </div>
  );
}

/** Laptop shortcuts: N captures, / searches, ⌘K opens the palette. Ignored while typing (⌘K still opens). */
export function useLaptopShortcuts({ enabled, go, onCapture, onPalette }: { enabled: boolean; go: (path: string) => void; onCapture: () => void; onPalette: () => void }) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      const cmd = event.metaKey || event.ctrlKey;
      if (cmd && event.key.toLowerCase() === "k") { event.preventDefault(); onPalette(); return; }
      if (typingInField() || event.altKey || cmd) return;
      if (event.key === "n" || event.key === "N") { event.preventDefault(); onCapture(); return; }
      if (event.key === "/") {
        event.preventDefault();
        if ((DEMO ? demoRoute().pathname : location.pathname) === "/vault") {
          const field = document.querySelector<HTMLInputElement>("input[aria-label='Search the Vault']");
          field?.focus();
          field?.select();
        } else go("/vault?search=1");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, go, onCapture, onPalette]);
}
