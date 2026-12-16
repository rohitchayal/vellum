import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { youtubeId, youtubeStart } from "../../shared/video";
import { videoFraction } from "../../shared/todo";
import "./video.css";

const ORIGIN = "https://www.youtube-nocookie.com";
/** Position and size of the floating player, kept for this session (not saved). */
const memory: { pos: { x: number; y: number } | null; width: number | null } = { pos: null, width: null };
const BAR = 0;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** Top limit for the floating player: never under the status bar / clock. */
const topLimit = () => { const probe = document.querySelector(".status-frost"); return Math.max(4, (probe?.getBoundingClientRect().height || 0) + 4); };

const send = (frame: HTMLIFrameElement | null, message: object) => frame?.contentWindow?.postMessage(JSON.stringify(message), ORIGIN);

/**
 * A YouTube video as a block (Rohit, 15 Dec): plays inside Vellum, never opens the YouTube app. One iframe, made on
 * the first tap and never re-made: when the block scrolls out of view while it is playing, the same frame is moved
 * with CSS into a small player in the corner (Logseq style, draggable). The X docks it back to its block, out of view,
 * and the sound keeps playing. Scrolling back shows it in its block again.
 */
export type VideoHandle = { /** The player's current time in seconds (last reported). */ time: () => number; seek: (seconds: number) => void };

export const VideoBlock = forwardRef<VideoHandle, { url: string; /** How far it has been watched, 0..1 (from the player's own time and length). */ onProgress?: (fraction: number) => void; /** The watch page: start at once, and float whenever the top slot is out of view (paused or not). */ autoStart?: boolean; watch?: boolean; /** Share of the video actually played (not seeked past), 0..1. */ onWatched?: (fraction: number) => void; /** Already played share from earlier visits, 0..1. */ watchedBefore?: number }>(function VideoBlock({ url, onProgress, autoStart = false, watch = false, onWatched, watchedBefore = 0 }, ref) {
  const progressRef = useRef(onProgress);
  progressRef.current = onProgress;
  const watchedRef = useRef(onWatched);
  watchedRef.current = onWatched;
  const playedSeconds = useRef(0);
  const lastSample = useRef<number | null>(null);
  const playingNow = useRef(false);
  const beforeRef = useRef(watchedBefore);
  const id = youtubeId(url);
  const slot = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const me = useRef(Math.random().toString(36).slice(2));
  const durationRef = useRef(0);
  const [started, setStarted] = useState(autoStart);
  const timeRef = useRef(0);
  const nudged = useRef(false);
  const playedOnce = useRef(false);
  const frameBox = useRef<HTMLDivElement>(null);
  const lastRect = useRef<DOMRect | null>(null);
  const [engaged, setEngaged] = useState(false);
  const [visible, setVisible] = useState(true);
  const [dismissed, setDismissed] = useState(false);
  const [pos, setPosState] = useState<{ x: number; y: number } | null>(memory.pos);
  const [width, setWidthState] = useState<number | null>(memory.width);
  const setPos = (p: { x: number; y: number }) => { memory.pos = p; setPosState(p); };
  const setWidth = (w: number) => { memory.width = w; setWidthState(w); };
  /** The watch page's float button popped the video out: it floats even while the top slot is in view, and the slot collapses. */
  const [popped, setPopped] = useState(false);
  const floating = popped || ((watch ? started : engaged) && !visible && !dismissed);
  const collapsed = watch && popped;

  // While a player floats, the iPhone "page steps back behind a sheet" effect is off: a transform on the page would trap
  // the floating frame inside it, under the sheet.
  useEffect(() => {
    if (!floating) return;
    document.documentElement.classList.add("yt-floating");
    return () => document.documentElement.classList.remove("yt-floating");
  }, [floating]);

  useEffect(() => {
    const node = slot.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (frameBox.current) lastRect.current = frameBox.current.getBoundingClientRect();
      setVisible(entry.isIntersecting);
      if (entry.isIntersecting) setDismissed(false);
    }, { threshold: 0.05 });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      let data: { event?: string; info?: unknown } | null = null;
      try { data = typeof event.data === "string" ? JSON.parse(event.data) : event.data; } catch { return; }
      const info = data?.info as { playerState?: number; currentTime?: number; duration?: number } | number | undefined;
      if (autoStart && (data?.event === "onReady" || data?.event === "initialDelivery") && !nudged.current) {
        // The watch page should start playing; autoplay alone is sometimes refused (iPhone), so ask the player once.
        nudged.current = true;
        for (const ms of [300, 1200, 2500]) window.setTimeout(() => { if (!playedOnce.current) send(frame.current, { event: "command", func: "playVideo", args: [] }); }, ms);
      }
      if (data?.event === "infoDelivery" && info && typeof info === "object" && typeof info.currentTime === "number") {
        const duration = typeof info.duration === "number" && info.duration > 0 ? info.duration : durationRef.current;
        timeRef.current = info.currentTime;
        // Actual playback: add the advance since the last report only while playing and only when it is a small
        // forward step (a seek jumps further, or backwards, and is not counted).
        if (playingNow.current && lastSample.current !== null) {
          const step = info.currentTime - lastSample.current;
          if (step > 0 && step < 2.5) playedSeconds.current += step;
        }
        lastSample.current = info.currentTime;
        if (duration > 0 && watchedRef.current) watchedRef.current(Math.min(1, beforeRef.current + playedSeconds.current / duration));
        if (duration > 0) { durationRef.current = duration; progressRef.current?.(videoFraction(info.currentTime, duration)); }
      }
      const state = data?.event === "onStateChange" ? info : data?.event === "infoDelivery" ? (info as { playerState?: number } | undefined)?.playerState : undefined;
      if (typeof state !== "number") return;
      if (state === 1) { playingNow.current = true; playedOnce.current = true; setEngaged(true); window.dispatchEvent(new CustomEvent("vellum:video-playing", { detail: me.current })); }
      else if (state !== 1 && typeof state === "number") playingNow.current = false;
      if (state === 0) { setEngaged(false); progressRef.current?.(1); }
    };
    // Only one video plays at a time.
    const onOther = (event: Event) => {
      if ((event as CustomEvent).detail === me.current) return;
      send(frame.current, { event: "command", func: "pauseVideo", args: [] });
      setEngaged(false);
    };
    window.addEventListener("message", onMessage);
    window.addEventListener("vellum:video-playing", onOther);
    return () => { window.removeEventListener("message", onMessage); window.removeEventListener("vellum:video-playing", onOther); };
  }, []);

  const sizeOf = (box: DOMRect) => ({ w: box.width, h: box.height });
  function track(move: (e: PointerEvent) => void) {
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  function drag(event: React.PointerEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest("button")) return;
    event.preventDefault();
    const el = event.currentTarget.closest(".yt-frame") as HTMLElement;
    const { w, h } = sizeOf(el.getBoundingClientRect());
    const dx = event.clientX - el.getBoundingClientRect().left;
    const dy = event.clientY - el.getBoundingClientRect().top;
    track((e) => setPos({ x: clamp(e.clientX - dx, 4, window.innerWidth - w - 4), y: clamp(e.clientY - dy, topLimit(), window.innerHeight - h - 4) }));
  }

  function resize(event: React.PointerEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    const el = event.currentTarget.closest(".yt-frame") as HTMLElement;
    const box = el.getBoundingClientRect();
    const x0 = event.clientX;
    const w0 = box.width;
    const growLeft = box.left + box.width / 2 > window.innerWidth / 2;
    track((e) => {
      const max = Math.min(window.innerWidth - 8, (window.innerHeight - BAR - 8) * 16 / 9);
      const w = clamp(w0 + (growLeft ? x0 - e.clientX : e.clientX - x0), Math.min(180, max), max);
      setWidth(w);
      const h = w * 9 / 16 + BAR;
      const left = growLeft ? box.right - w : box.left;
      setPos({ x: clamp(left, 4, window.innerWidth - w - 4), y: clamp(box.top, topLimit(), window.innerHeight - h - 4) });
    });
  }

  // iPhone keyboard: lift the default (not dragged) floating player above the keyboard.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!watch || !vv) return;
    const update = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty("--kb", Math.round(kb) + "px");
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => { vv.removeEventListener("resize", update); vv.removeEventListener("scroll", update); document.documentElement.style.setProperty("--kb", "0px"); };
  }, [watch]);

  // Keep it on screen when the window or the keyboard changes size.
  useEffect(() => {
    const onResize = () => {
      if (!memory.pos) return;
      const w = memory.width || 250;
      const h = w * 9 / 16 + BAR;
      setPos({ x: clamp(memory.pos.x, 4, Math.max(4, window.innerWidth - w - 4)), y: clamp(memory.pos.y, topLimit(), Math.max(topLimit(), window.innerHeight - h - 4)) });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useImperativeHandle(ref, () => ({
    time: () => timeRef.current,
    seek: (seconds: number) => {
      send(frame.current, { event: "command", func: "seekTo", args: [Math.max(0, seconds), true] });
      send(frame.current, { event: "command", func: "playVideo", args: [] });
    },
  }), []);

  // Smooth move between the top slot and the floating corner (and back): FLIP on the same frame, so the iframe never reloads.
  useLayoutEffect(() => {
    const el = frameBox.current;
    if (!el) return;
    const prev = lastRect.current;
    const now = el.getBoundingClientRect();
    lastRect.current = now;
    if (!watch || !prev || !now.width || typeof el.animate !== "function") return;
    const dx = prev.left - now.left, dy = prev.top - now.top, scale = prev.width / now.width;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(scale - 1) < 0.01) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    el.animate([{ transformOrigin: "0 0", transform: `translate(${dx}px, ${dy}px) scale(${scale})` }, { transformOrigin: "0 0", transform: "none" }], { duration: 340, easing: "cubic-bezier(.22, 1, .36, 1)" });
  }, [floating, watch]);

  if (!id) return null;
  const start = youtubeStart(url);
  const src = ORIGIN + "/embed/" + id + "?playsinline=1&autoplay=1&rel=0&modestbranding=1&iv_load_policy=3&enablejsapi=1&origin=" + encodeURIComponent(window.location.origin) + (start ? "&start=" + start : "");
  return (
    <div className={collapsed ? "yt-slot collapsed" : "yt-slot"} ref={slot} data-testid="video-block" data-floating={floating ? "true" : undefined}>
      <div ref={frameBox} className={floating ? "yt-frame float" : "yt-frame"} style={floating ? { ...(pos ? { left: pos.x, top: pos.y, right: "auto", bottom: "auto" } : {}), ...(width ? { width } : {}) } : undefined} data-testid={floating ? "video-float" : undefined}>
        {floating ? (
          <button type="button" className="yt-x" data-testid="video-float-close" aria-label="Close the small player (the sound keeps playing)" title="Close the small player. The sound keeps playing." onClick={() => {
            if (!watch) return setDismissed(true);
            // Watch page: the dock control puts the video back in its top slot (smoothly, same player).
            if (frameBox.current) lastRect.current = frameBox.current.getBoundingClientRect();
            setPopped(false);
            setDismissed(false);
            slot.current?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        ) : null}
        {floating ? (
          <div className="yt-grip-btn" data-testid="video-float-grip" aria-label="Drag the small player" onPointerDown={drag} onPointerMove={(e) => e.preventDefault()}>
            <svg viewBox="0 0 12 20" aria-hidden="true"><circle cx="3.5" cy="4" r="1.6" /><circle cx="8.5" cy="4" r="1.6" /><circle cx="3.5" cy="10" r="1.6" /><circle cx="8.5" cy="10" r="1.6" /><circle cx="3.5" cy="16" r="1.6" /><circle cx="8.5" cy="16" r="1.6" /></svg>
          </div>
        ) : null}
        {watch && !floating && started ? (
          <button type="button" className="yt-popout" data-testid="video-popout" aria-label="Float the video" title="Float the video" onClick={() => {
            if (frameBox.current) lastRect.current = frameBox.current.getBoundingClientRect();
            setPopped(true);
          }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><rect x="12" y="11" width="7" height="6" rx="1" /></svg>
          </button>
        ) : null}
        <div className="yt-media">
          {started ? (
            <iframe ref={frame} src={src} title="Video" allow="autoplay; encrypted-media; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin"
              onLoad={() => {
                send(frame.current, { event: "listening", id: 1, channel: "widget" });
                // The watch page starts playing: autoplay alone is sometimes refused, so ask the player (a few tries until it plays).
                if (autoStart) for (const ms of [400, 1200, 2500, 4000, 6000, 8000]) window.setTimeout(() => { if (!playedOnce.current) send(frame.current, { event: "command", func: "playVideo", args: [] }); }, ms);
              }} />
          ) : (
            <button type="button" className="yt-facade" data-testid="video-play" aria-label="Play video" style={{ backgroundImage: "url(https://i.ytimg.com/vi/" + id + "/hqdefault.jpg)" }} onClick={() => setStarted(true)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" /><path d="M10 8l6 4-6 4z" /></svg>
            </button>
          )}
        </div>
        {floating ? <div className="yt-resize" data-testid="video-float-resize" role="presentation" aria-label="Resize the small player" onPointerDown={resize}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10 10 20M20 16l-4 4" /></svg></div> : null}
      </div>
    </div>
  );
});

/** A video card's still preview (no player): tapping it opens the watch page. */
export function VideoThumb({ url }: { url: string }) {
  const id = youtubeId(url);
  if (!id) return null;
  return (
    <span className="yt-slot" data-testid="video-thumb" aria-hidden="true">
      <span className="yt-frame">
        <span className="yt-facade" style={{ backgroundImage: "url(https://i.ytimg.com/vi/" + id + "/hqdefault.jpg)" }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" /><path d="M10 8l6 4-6 4z" /></svg>
        </span>
      </span>
    </span>
  );
}

/** A small red YouTube play icon, put in front of a YouTube link's title (the title keeps its font). */
export function YouTubeIcon() {
  return (
    <svg className="yt-icon" viewBox="0 0 28 20" aria-label="YouTube" role="img" data-testid="youtube-icon">
      <rect x="0.5" y="0.5" width="27" height="19" rx="5" fill="#ff0033" />
      <path d="M11.5 5.8v8.4L18.6 10z" fill="#fff" />
    </svg>
  );
}
