import { useState } from "react";
import { DEMO_GUIDE_ID, ensureDemoBook, resetDemo } from "./seed";
import { isIPhone } from "../device";

type Props = {
  pathname: string;
  hasTabs: boolean;
  go: (path: string) => void;
};

/** Compact 4-button one-tap Demo bar. Auto-hides via CSS when Margin Mode's bottom toolbar is active. */
export function DemoBar({ pathname, hasTabs, go }: Props) {
  const [collapsed, setCollapsed] = useState(() => {
    try { return sessionStorage.getItem("vellum-demo-bar") === "collapsed"; } catch { return false; }
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const toggle = (next: boolean) => {
    try { sessionStorage.setItem("vellum-demo-bar", next ? "collapsed" : "open"); } catch { /* ignore */ }
    setCollapsed(next);
  };

  const openMargin = async () => {
    if (isIPhone()) return;
    if (working) return;
    setWorking(true);
    const timer = window.setTimeout(() => setBusy("margin"), 100);
    try {
      const id = await ensureDemoBook();
      if (id) go(`/read/${encodeURIComponent(id)}?demo=margin&t=${Date.now()}`);
    } finally {
      window.clearTimeout(timer);
      setBusy(null);
      setWorking(false);
    }
  };

  const openAsk = async () => {
    if (working) return;
    setWorking(true);
    const timer = window.setTimeout(() => setBusy("ask"), 100);
    try {
      // If already reading a book or the guide, open Ask AI right here; otherwise open Pride and Prejudice (or guide) with Ask AI open.
      const m = pathname.match(/^\/read\/([^/]+)/);
      const id = m ? decodeURIComponent(m[1]) : (await ensureDemoBook()) || DEMO_GUIDE_ID;
      go(`/read/${encodeURIComponent(id)}?demo=ask&t=${Date.now()}`);
    } finally {
      window.clearTimeout(timer);
      setBusy(null);
      setWorking(false);
    }
  };

  if (collapsed) {
    return (
      <button
        type="button"
        className={`demo-chip${hasTabs ? " above-tabs" : ""}`}
        data-testid="demo-expand"
        onClick={() => toggle(false)}
      >
        Demo
      </button>
    );
  }

  return (
    <nav
      className={`demo-bar${hasTabs ? " above-tabs" : ""}`}
      aria-label="Demo tour"
      data-testid="demo-bar"
    >
      {!isIPhone() ? <button
        type="button"
        className={`demo-btn${pathname.startsWith("/read/") && !pathname.includes(DEMO_GUIDE_ID) ? " on" : ""}`}
        data-testid="demo-btn-margin"
        disabled={working}
        onClick={() => void openMargin()}
      >
        {busy === "margin" ? "Opening…" : "Margin"}
      </button> : null}
      <button
        type="button"
        className="demo-btn"
        data-testid="demo-btn-ask"
        disabled={working}
        onClick={() => void openAsk()}
      >
        {busy === "ask" ? "Opening…" : "Ask AI"}
      </button>
      <button
        type="button"
        className={`demo-btn${pathname === "/page/ideas" ? " on" : ""}`}
        data-testid="demo-btn-ideas"
        onClick={() => go("/page/ideas")}
      >
        #ideas
      </button>
      <button
        type="button"
        className={`demo-btn${pathname === "/" ? " on" : ""}`}
        data-testid="demo-btn-library"
        onClick={() => go("/")}
      >
        Library
      </button>
      <span className="demo-sep" aria-hidden="true" />
      <button
        type="button"
        className="demo-util"
        title="Reset demo"
        data-testid="demo-reset"
        onClick={() => {
          if (confirm("Reset the demo? Sample books and notes come back, and anything you added here is cleared.")) void resetDemo();
        }}
      >
        Reset
      </button>
      <button
        type="button"
        className="demo-util"
        aria-label="Hide demo bar"
        data-testid="demo-collapse"
        onClick={() => toggle(true)}
      >
        ×
      </button>
    </nav>
  );
}
