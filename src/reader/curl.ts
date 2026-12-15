/**
 * A paper page curl, like Apple Books: the page lifts from the edge the finger pulls, folds along a line that follows
 * the finger, shows its paper back, and casts a soft shadow on the page underneath.
 *
 * Only transforms change while it runs (the compositor moves layers; nothing is repainted or laid out):
 *  - `page`, the other real page taking part (laid out ahead in its own frame), sits in `win`, a clipping window
 *    whose edge is the fold. Forward, the window lies right of the fold and shows the next page there, over the
 *    current one. Back, it lies left of the fold and shows the previous page coming back over the current one.
 *    The page inside is counter-moved, so it stays put on screen while the window's edge sweeps across it.
 *  - The back of the sheet, a shadow past the fold and one cast by the lifted edge: fixed-size layers moved,
 *    turned and stretched by transforms.
 *
 * Geometry (page box W x H, x from the left): the lifted edge is at E (W: flat, -W: fully turned). The fold is half
 * way between E and the page's own edge, F = (E + W) / 2, leaning with how high the finger holds the page. The
 * current page's front shows left of E, its back covers E..F, and the page underneath shows right of F.
 */
export type CurlSetup = {
  /** The clipping window (inside a box over the page with overflow hidden) and the page frame inside it. */
  win: HTMLElement;
  page: HTMLElement;
  /** Copies of the running head and footer, moved with `page` (the whole page turns, not just its text). */
  extra?: HTMLElement;
  /** The reader: its own head and footer go under the page box while the curl runs. */
  host?: HTMLElement | null;
  /** 1: the current page turns away (forward). -1: the previous page comes back over the current one. */
  dir: 1 | -1;
  /** A box over the page (same size and place) holding the back and the shadows. */
  fx: HTMLElement;
  /** The paper colour of the page (the back of the sheet is paper too). */
  paper: string;
  night: boolean;
  width: number;
  height: number;
};

export type Curl = {
  /** Follow the finger: `dx` px moved since the swipe began, `fy` how high (0 top .. 1 bottom) it holds the page. */
  move: (dx: number, fy: number) => void;
  /** Let go: finish the turn (`turn`) or lay the page back, then run `done` (in the frame the curl ends). */
  settle: (turn: boolean, done: () => void) => void;
  /** Stop at once and clear everything (the page went away). */
  stop: () => void;
  /** A settle still running ends now, at its end (a new touch should not wait for it). */
  finishNow: () => void;
  /** The lifted edge (for tests and measurements). */
  edge: () => number;
};

const ease = (t: number) => 1 - Math.pow(1 - t, 3);
const f = (n: number) => n.toFixed(2);

export function startCurl(s: CurlSetup): Curl {
  const { win, page, dir, fx, width: W, height: H } = s;
  const part = (cls: string) => {
    let el = fx.querySelector<HTMLElement>(`.${cls}`);
    if (!el) {
      el = fx.ownerDocument.createElement("div");
      el.className = cls;
      fx.appendChild(el);
    }
    return el;
  };
  const back = part("curl-back");
  const shade = part("curl-shade");
  const cast = part("curl-cast");
  // Tall enough to cover the page at any lean; the window is wide enough for any fold position.
  const tall = Math.ceil(Math.hypot(W, H) * 1.3);
  const wide = 2 * W + 4;
  win.style.width = `${wide}px`;
  win.style.height = `${tall}px`;
  for (const el of [back, shade, cast]) { el.style.height = `${tall}px`; el.style.top = "0px"; }
  back.style.width = shade.style.width = cast.style.width = "100px";
  // At night a dark-on-dark fold would vanish: the back catches a little light, with a faint rim on both edges.
  back.style.background = s.night
    ? `linear-gradient(to right, rgba(255,255,255,.16) 0%, rgba(255,255,255,.05) 3%, rgba(255,255,255,.09) 42%, rgba(0,0,0,.22) 86%, rgba(0,0,0,.5) 99%, rgba(255,255,255,.12) 100%), ${s.paper}`
    : `linear-gradient(to right, rgba(0,0,0,.13) 0%, rgba(255,255,255,.22) 45%, rgba(0,0,0,.07) 86%, rgba(0,0,0,.24) 100%), ${s.paper}`;
  fx.classList.add("on");
  win.classList.add("curling");
  win.style.background = s.paper;
  s.host?.classList.add("page-curling");
  const rest = dir > 0 ? W : -W;
  const turned = dir > 0 ? -W : W;
  let E = rest;
  let fy = 0.5;
  let raf = 0;
  let stopped = false;
  let pending: { to: number; done: () => void } | null = null;

  const draw = () => {
    const F = (E + W) / 2;
    const lifted = W - F; // how much of the page is folded over
    // The fold leans with where the finger holds the page (lower: the bottom corner leads), less as the page flattens.
    const lean = Math.max(-0.3 * W, Math.min(0.3 * W, (fy - 0.5) * 0.5 * lifted));
    const angle = Math.atan2(2 * lean, H); // clockwise from vertical
    const deg = (angle * 180) / Math.PI;
    // The fold line through (F, H/2). The window's left edge (forward) or right edge (back) lies on it.
    const along = dir > 0 ? 0 : -wide;
    win.style.transform = `translate(${f(F)}px,${f(H / 2)}px) rotate(${f(deg)}deg) translate(${along}px,${f(-tall / 2)}px)`;
    const pt = `translate(${-along}px,${f(tall / 2)}px) rotate(${f(-deg)}deg) translate(${f(-F)}px,${f(-H / 2)}px)`;
    page.style.transform = pt;
    if (s.extra) s.extra.style.transform = pt;
    const show = lifted > 0.5 && F > 0.5;
    const backW = Math.max(0, Math.min(lifted, F - Math.max(E, -W)));
    // Every shading layer is placed with its own rotation about the fold's middle.
    const at = (x: number) => `translate(${f(F)}px,${f(H / 2)}px) rotate(${f(deg)}deg) translate(${f(x)}px,${f(-tall / 2)}px)`;
    back.style.transform = `${at(-backW)} scaleX(${(backW / 100).toFixed(4)})`;
    back.style.opacity = show && backW > 0.5 ? "1" : "0";
    const reach = Math.min(70, Math.max(10, lifted * 0.35));
    shade.style.transform = `${at(0)} scaleX(${f(reach / 100)})`;
    shade.style.opacity = show ? f(Math.min(1, lifted / (W * 0.25))) : "0";
    const castW = Math.min(36, Math.max(6, backW * 0.25));
    cast.style.transform = `${at(-backW - castW)} scaleX(${f(castW / 100)})`;
    cast.style.opacity = show && E > -W + 2 ? f(Math.min(0.9, backW / (W * 0.3))) : "0";
  };

  const clear = () => {
    cancelAnimationFrame(raf);
    fx.classList.remove("on");
    win.classList.remove("curling");
    win.style.transform = "";
    page.style.transform = "";
    win.style.background = "";
    s.host?.classList.remove("page-curling");
    if (s.extra) { s.extra.style.transform = ""; s.extra.textContent = ""; }
    for (const el of [back, shade, cast]) { el.style.opacity = "0"; el.style.transform = ""; }
  };

  /** The page has landed: the caller swaps pages in this same task, so the curl goes in the frame the turn commits. */
  const land = () => {
    if (stopped || !pending) return;
    stopped = true;
    E = pending.to;
    const { done } = pending;
    pending = null;
    cancelAnimationFrame(raf);
    done();
    clear();
  };

  draw();
  return {
    move(dx, y) {
      if (stopped) return;
      fy = y;
      // The lifted edge travels about twice as fast as the finger (it is the fold, half way, that sits under it).
      const pull = dir > 0 ? Math.min(0, dx) : Math.max(0, dx);
      E = Math.max(-W, Math.min(W, rest + pull * 1.9));
      draw();
    },
    settle(turnIt, done) {
      if (stopped) return;
      const from = E;
      const to = turnIt ? turned : rest;
      const span = Math.abs(to - from) / (2 * W);
      const duration = Math.round(340 * Math.max(0.35, Math.min(1, span * 1.4)));
      const t0 = performance.now();
      const fy0 = fy;
      pending = { to, done };
      const step = (now: number) => {
        if (stopped) return;
        const t = Math.min(1, (now - t0) / duration);
        E = from + (to - from) * ease(t);
        fy = 0.5 + (fy0 - 0.5) * (1 - t * 0.5);
        if (t < 1) { draw(); raf = requestAnimationFrame(step); return; }
        land();
      };
      raf = requestAnimationFrame(step);
      // Safety: a hidden or throttled page may never run its frames.
      window.setTimeout(() => { if (!stopped) land(); }, duration + 200);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      pending = null;
      clear();
    },
    finishNow() { if (pending && !stopped) land(); },
    edge: () => E,
  };
}
