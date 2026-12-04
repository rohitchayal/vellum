import { useEffect, useRef, useState, type ReactNode } from "react";
import { isIPad } from "../device";
import { InboxComposer } from "../vault/Inbox";
import type { Highlight } from "../storage/db";

/** Which navigation the iPad gets: a full sidebar in landscape, a slim rail (icons and labels) in portrait. */
export type PadNav = "sidebar" | "rail" | null;

function navFor(width: number): PadNav {
  if (!isIPad() || width < 700) return null; // iPhone, laptop, and a narrow Split View window keep their own layout
  return width >= 1000 ? "sidebar" : "rail";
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

export type NavPlace = "library" | "vault" | "inbox" | "search" | "settings" | "other";

const ICONS: Record<Exclude<NavPlace, "other">, ReactNode> = {
  library: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H9v16H5.5A1.5 1.5 0 0 1 4 18.5zM9 4h3.5A1.5 1.5 0 0 1 14 5.5V20H9zM15 6.2l2.9-.8a1.5 1.5 0 0 1 1.8 1l3 11.1a1.5 1.5 0 0 1-1 1.8l-2.9.8" /></svg>,
  vault: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h10a1.5 1.5 0 0 1 1.5 1.5v15.5L12 16.6l-6.5 3.9V5A1.5 1.5 0 0 1 7 3.5z" /></svg>,
  inbox: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 13.5 6 5.5h12l2.5 8v5A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5zM3.5 13.5H8.5l1.2 2.5h4.6l1.2-2.5h5" /></svg>,
  search: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 5.5 5.5" /></svg>,
  settings: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" /></svg>,
};

const ITEMS: { id: Exclude<NavPlace, "other">; label: string; path: string }[] = [
  { id: "library", label: "Library", path: "/" },
  { id: "vault", label: "Vault", path: "/vault" },
  { id: "inbox", label: "Inbox", path: "/vault?kind=inbox" },
  { id: "search", label: "Search", path: "/vault?search=1" },
  { id: "settings", label: "Settings", path: "/settings" },
];

/** The iPad sidebar (landscape) or rail (portrait): + Capture on top, then the places. */
export function SideNav({ mode, active, go, onCapture }: { mode: "sidebar" | "rail"; active: NavPlace; go: (path: string) => void; onCapture: () => void }) {
  return (
    <nav className={`side-nav ${mode}`} aria-label="Vellum" data-testid="side-nav">
      {mode === "sidebar" ? <div className="side-brand"><img src="/icon-192.png" width="30" height="30" alt="" /><span>Vellum</span></div> : null}
      <button type="button" className="side-capture" data-testid="capture-open" onClick={onCapture}>
        <span aria-hidden="true" className="side-capture-plus">+</span>
        <span>Capture</span>
      </button>
      <ul>
        {ITEMS.map((item) => (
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

/** The floating + (iPhone and laptop, where there is no sidebar). */
export function CaptureButton({ onCapture }: { onCapture: () => void }) {
  return (
    <button type="button" className="capture-fab" data-testid="capture-open" aria-label="New capture" title="New capture" onClick={onCapture}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
    </button>
  );
}

/** One capture sheet for every way in: Paste or write, Voice, Photo. Kept cards go to the Vault Inbox. */
export function CaptureSheet({ onClose, onAdded, onKept, onRead, onSaveArticle }: { onClose: () => void; onAdded: (card: Highlight) => void; onKept: (card: Highlight, message: string) => void; onRead: (card: Highlight) => void; onSaveArticle: (url: string) => Promise<string> }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !(event.target as HTMLElement).closest?.(".inbox.open")) onClose(); };
    window.addEventListener("keydown", key);
    box.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="capture-scrim" data-testid="capture-sheet" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="capture-panel" role="dialog" aria-modal="true" aria-labelledby="capture-title" ref={box}>
        <div className="capture-head">
          <h2 id="capture-title">New capture</h2>
          <button type="button" className="capture-close" aria-label="Close" data-testid="capture-close" onClick={onClose}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <p className="capture-sub">It goes to your Vault Inbox.</p>
        <InboxComposer variant="big" onAdded={onAdded} onKept={(card, message) => { onKept(card, message); onClose(); }} onRead={(card) => { onClose(); onRead(card); }} onSaveArticle={onSaveArticle} />
      </div>
    </div>
  );
}
