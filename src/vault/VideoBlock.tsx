import { useEffect, useRef, useState } from "react";
import { youtubeId, youtubeStart } from "../../shared/video";
import { videoFraction } from "../../shared/todo";
import "./video.css";

const ORIGIN = "https://www.youtube-nocookie.com";
/** Position and size of the floating player, kept for this session (not saved). */
const memory: { pos: { x: number; y: number } | null; width: number | null } = { pos: null, width: null };
const BAR = 0;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const send = (frame: HTMLIFrameElement | null, message: object) => frame?.contentWindow?.postMessage(JSON.stringify(message), ORIGIN);

/**
 * A YouTube video as a block (Rohit, 15 Dec): plays inside Vellum, never opens the YouTube app. One iframe, made on
 * the first tap and never re-made: when the block scrolls out of view while it is playing, the same frame is moved
 * with CSS into a small player in the corner (Logseq style, draggable). The X docks it back to its block, out of view,
 * and the sound keeps playing. Scrolling back shows it in its block again.
 */
export function VideoBlock({ url, onProgress }: { url: string; /** How far it has been watched, 0..1 (from the player's own time and length). */ onProgress?: (fraction: number) => void }) {
  const progressRef = useRef(onProgress);
  progressRef.current = onProgress;
  const id = youtubeId(url);
  const slot = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const me = useRef(Math.random().toString(36).slice(2));
  const durationRef = useRef(0);
  const [started, setStarted] = useState(false);
  const [engaged, setEngaged] = useState(false);
  const [visible, setVisible] = useState(true);
  const [dismissed, setDismissed] = useState(false);
  const [pos, setPosState] = useState<{ x: number; y: number } | null>(memory.pos);
  const [width, setWidthState] = useState<number | null>(memory.width);
  const setPos = (p: { x: number; y: number }) => { memory.pos = p; setPosState(p); };
  const setWidth = (w: number) => { memory.width = w; setWidthState(w); };
  const floating = engaged && !visible && !dismissed;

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
      if (data?.event === "infoDelivery" && info && typeof info === "object" && typeof info.currentTime === "number") {
        const duration = typeof info.duration === "number" && info.duration > 0 ? info.duration : durationRef.current;
        if (duration > 0) { durationRef.current = duration; progressRef.current?.(videoFraction(info.currentTime, duration)); }
      }
      const state = data?.event === "onStateChange" ? info : data?.event === "infoDelivery" ? (info as { playerState?: number } | undefined)?.playerState : undefined;
      if (typeof state !== "number") return;
      if (state === 1) { setEngaged(true); window.dispatchEvent(new CustomEvent("vellum:video-playing", { detail: me.current })); }
      else if (state === 0) { setEngaged(false); progressRef.current?.(1); }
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
    track((e) => setPos({ x: clamp(e.clientX - dx, 4, window.innerWidth - w - 4), y: clamp(e.clientY - dy, 4, window.innerHeight - h - 4) }));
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
      setPos({ x: clamp(left, 4, window.innerWidth - w - 4), y: clamp(box.top, 4, window.innerHeight - h - 4) });
    });
  }

  // Keep it on screen when the window or the keyboard changes size.
  useEffect(() => {
    const onResize = () => {
      if (!memory.pos) return;
      const w = memory.width || 250;
      const h = w * 9 / 16 + BAR;
      setPos({ x: clamp(memory.pos.x, 4, Math.max(4, window.innerWidth - w - 4)), y: clamp(memory.pos.y, 4, Math.max(4, window.innerHeight - h - 4)) });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  if (!id) return null;
  const start = youtubeStart(url);
  const src = ORIGIN + "/embed/" + id + "?playsinline=1&autoplay=1&rel=0&modestbranding=1&iv_load_policy=3&enablejsapi=1&origin=" + encodeURIComponent(window.location.origin) + (start ? "&start=" + start : "");
  return (
    <div className="yt-slot" ref={slot} data-testid="video-block" data-floating={floating ? "true" : undefined}>
      <div className={floating ? "yt-frame float" : "yt-frame"} style={floating ? { ...(pos ? { left: pos.x, top: pos.y, right: "auto", bottom: "auto" } : {}), ...(width ? { width } : {}) } : undefined} data-testid={floating ? "video-float" : undefined}>
        {floating ? (
          <button type="button" className="yt-x" data-testid="video-float-close" aria-label="Close the small player (the sound keeps playing)" title="Close the small player. The sound keeps playing." onClick={() => setDismissed(true)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        ) : null}
        {floating ? (
          <div className="yt-grip-btn" data-testid="video-float-grip" aria-label="Drag the small player" onPointerDown={drag} onPointerMove={(e) => e.preventDefault()}>
            <svg viewBox="0 0 12 20" aria-hidden="true"><circle cx="3.5" cy="4" r="1.6" /><circle cx="8.5" cy="4" r="1.6" /><circle cx="3.5" cy="10" r="1.6" /><circle cx="8.5" cy="10" r="1.6" /><circle cx="3.5" cy="16" r="1.6" /><circle cx="8.5" cy="16" r="1.6" /></svg>
          </div>
        ) : null}
        <div className="yt-media">
          {started ? (
            <iframe ref={frame} src={src} title="Video" allow="autoplay; encrypted-media" allowFullScreen referrerPolicy="strict-origin-when-cross-origin"
              onLoad={() => send(frame.current, { event: "listening", id: 1, channel: "widget" })} />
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
