import { Component, type ReactNode } from "react";
import { DEMO, demoRoot } from "./demo/demo";

/**
 * Catches a render error in one part of the screen so it can never freeze the app: the part
 * is dropped (onError closes it) and the reader keeps working. `fallback` replaces it if given.
 */
export class Boundary extends Component<{ children: ReactNode; onError?: (error: Error) => void; fallback?: ReactNode; name?: string }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    console.error(`[vellum] ${this.props.name || "view"} failed`, error);
    window.__vellumErrors = [...(window.__vellumErrors || []), `${this.props.name || "view"}: ${error.message}`];
    this.props.onError?.(error);
  }

  componentDidUpdate(previous: { children: ReactNode }) {
    // A fresh child (the part was reopened) gets a fresh chance.
    if (this.state.failed && previous.children !== this.props.children) this.setState({ failed: false });
  }

  render() {
    if (this.state.failed) return this.props.fallback ?? null;
    return this.props.children;
  }
}

/** The whole app: if everything fails, offer a way back instead of a blank or frozen screen. */
export function AppFallback() {
  return (
    <div className="app crash" role="alert" data-testid="app-crash">
      <div className="empty">
        <div className="kicker">Vellum</div>
        <h1>Something went wrong</h1>
        <p className="lede">Your highlights and notes are safe. Reload to carry on reading.</p>
        <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
          <button className="btn" onClick={() => window.location.assign(DEMO ? demoRoot : "/")}>Back to the library</button>
          {DEMO ? (
            <button className="btn" onClick={() => { void import("./demo/seed").then((m) => m.resetDemo()); }}>Reset demo</button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
