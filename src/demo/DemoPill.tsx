import { useEffect, useState } from "react";
import { resetDemo } from "./seed";

/** A small, dismissible pill: says this is the demo, and offers a reset. */
export function DemoPill() {
  const [hidden, setHidden] = useState(() => { try { return sessionStorage.getItem("vellum-demo-pill") === "hidden"; } catch { return false; } });
  useEffect(() => {
    document.documentElement.classList.toggle("demo-pill-on", !hidden);
    return () => document.documentElement.classList.remove("demo-pill-on");
  }, [hidden]);
  if (hidden) return null;
  return (
    <div className="demo-pill" role="status" data-testid="demo-pill">
      <span>Demo mode · data stays in your browser</span>
      <button type="button" data-testid="demo-reset" onClick={() => { if (confirm("Reset the demo? Sample books and notes come back, and anything you added here is cleared.")) void resetDemo(); }}>Reset demo</button>
      <button type="button" aria-label="Hide demo note" onClick={() => { try { sessionStorage.setItem("vellum-demo-pill", "hidden"); } catch { /* ignore */ } setHidden(true); }}>×</button>
    </div>
  );
}
