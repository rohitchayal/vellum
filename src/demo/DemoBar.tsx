import { useState } from "react";
import { DEMO_GUIDE_ID, getDemoBookId, resetDemo } from "./seed";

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

  const toggle = (next: boolean) => {
    try { sessionStorage.setItem("vellum-demo-bar", next ? "collapsed" : "open"); } catch { /* ignore */ }
    setCollapsed(next);
  };

  const openMargin = async () => {
    if (busy) return;
    setBusy("margin");
    try {
      const id = await getDemoBookId();
      if (id) go(`/read/${encodeURIComponent(id)}?demo=margin`);
    } finally {
      setBusy(null);
    }
  };

  const openAsk = async () => {
    if (busy) return;
    setBusy("ask");
    try {
      // If already reading a book or the guide, open Ask AI right here; otherwise open the guide with Ask AI open.
      const m = pathname.match(/^\/read\/([^/]+)/);
      const id = m ? decodeURIComponent(m[1]) : (await getDemoBookId()) || DEMO_GUIDE_ID;
      go(`/read/${encodeURIComponent(id)}?demo=ask&t=${Date.now()}`);
    } finally {
      setBusy(null);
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
      <button
        type="button"
        className={`demo-btn${pathname.startsWith("/read/") && !pathname.includes(DEMO_GUIDE_ID) ? " on" : ""}`}
        data-testid="demo-btn-margin"
        disabled={busy !== null}
        onClick={() => void openMargin()}
      >
        {busy === "margin" ? "Opening…" : "Margin"}
      </button>
      <button
        type="button"
        className="demo-btn"
        data-testid="demo-btn-ask"
        disabled={busy !== null}
        onClick={() => void openAsk()}
      >
        Ask AI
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
