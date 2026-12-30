import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useRecorder } from "../voice/useRecorder";
import { baseMime } from "../voice/notes";
import { appendComment } from "./comments";

type Failure = { blob: Blob; message: string };
type State = { busy: Record<string, number>; failed: Record<string, Failure>; message: Record<string, string>; active: string };
let state: State = { busy: {}, failed: {}, message: {}, active: "" };
const listeners = new Set<() => void>();
const queues = new Map<string, Promise<void>>();

function set(change: Partial<State>) {
  state = { ...state, ...change };
  for (const l of listeners) l();
}
function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  const next = { ...record };
  delete next[id];
  return next;
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => state;

export async function requestDictation(id: string, blob: Blob): Promise<string> {
  const response = await fetch(`/api/transcribe?id=${encodeURIComponent(id)}&mode=dictation`, {
    method: "POST",
    headers: { "content-type": baseMime(blob.type || "audio/webm") },
    body: blob,
  });
  const data = await response.json().catch(() => ({})) as { transcript?: string; message?: string };
  if (!response.ok) throw new Error(data.message || "Dictation could not be transcribed. Try again.");
  return (data.transcript || "").trim();
}

function send(id: string, blob: Blob) {
  set({ busy: { ...state.busy, [id]: (state.busy[id] || 0) + 1 }, failed: without(state.failed, id), message: without(state.message, id) });
  const job = (queues.get(id) || Promise.resolve()).then(async () => {
    let text = "";
    try {
      text = await requestDictation(id, blob);
    } catch (error) {
      set({ failed: { ...state.failed, [id]: { blob, message: "Dictation wasn't transcribed. Your comment is unchanged." } } });
      return;
    }
    if (!text) {
      set({ message: { ...state.message, [id]: "No speech was heard. Try again." } });
      return;
    }
    try {
      const row = await appendComment(id, text);
      if (!row) throw new Error("Note unavailable");
    } catch {
      set({ message: { ...state.message, [id]: `Could not save the dictation: ${text}` } });
    }
  }).finally(() => {
    const left = (state.busy[id] || 1) - 1;
    set({ busy: left > 0 ? { ...state.busy, [id]: left } : without(state.busy, id) });
  });
  queues.set(id, job);
}

/** Blur whichever field has the keyboard, in the app or in the book. */
export function dismissKeyboard() {
  let el = document.activeElement as HTMLElement | null;
  while (el?.tagName === "IFRAME") {
    const inner = (el as HTMLIFrameElement).contentDocument?.activeElement as HTMLElement | null;
    el.blur();
    el = inner;
  }
  if (el?.matches("textarea, input, [contenteditable=true]")) el.blur();
}

export function hasPendingDictation(id: string): boolean {
  return state.active.startsWith(id + "|") || Boolean(state.busy[id]) || Boolean(state.failed[id]);
}

let owner = 0;

export function Dictation({ id, onStart }: { id: string; onStart?: () => void }) {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  const target = useRef(id);
  const button = useRef<HTMLButtonElement>(null);
  const token = useRef(0);
  if (!token.current) token.current = ++owner;
  const rec = useRecorder(({ blob }) => {
    const key = `${target.current}|${token.current}`;
    if (state.active === key) set({ active: "" });
    send(target.current, blob);
  }, { finishOnUnmount: true });
  const key = `${id}|${token.current}`;

  useEffect(() => {
    if (rec.state === "idle" || rec.state === "denied" || rec.state === "error" || rec.state === "unsupported") {
      if (rec.state !== "idle" && state.active.endsWith(`|${token.current}`)) set({ active: "" });
    }
  }, [rec.state]);
  useEffect(() => () => {
    // A recording stopped by unmounting still delivers its audio; release the control after that.
    const mine = token.current;
    window.setTimeout(() => { if (state.active.endsWith(`|${mine}`)) set({ active: "" }); }, 500);
  }, []);

  const recording = rec.state === "recording";
  const capturing = recording || rec.state === "asking";
  // While recording, nothing should bring the keyboard back over the controls.
  useEffect(() => {
    if (!capturing) return;
    dismissKeyboard();
    const focus = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches?.("textarea, input, [contenteditable=true]")) target.blur();
    };
    document.addEventListener("focusin", focus, true);
    return () => document.removeEventListener("focusin", focus, true);
  }, [capturing]);
  // A card the reader made very small gives its quote's space to the comment while recording.
  // The card itself keeps the size the reader chose.
  useLayoutEffect(() => {
    if (!capturing) return;
    const card = button.current?.closest(".note-card") as HTMLElement | null;
    if (!card) return;
    const update = () => { card.toggleAttribute("data-dictation-compact", card.getBoundingClientRect().height < 340); };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(card);
    return () => {
      observer.disconnect();
      card.removeAttribute("data-dictation-compact");
    };
  }, [capturing]);

  const busy = Boolean(current.busy[id]);
  const failed = current.failed[id];
  const error = rec.state === "denied" ? "Microphone access was denied." :
    rec.state === "unsupported" ? "This browser can't record audio." :
    rec.state === "error" ? "The microphone couldn't start." :
    current.message[id] || "";
  const another = Boolean(current.active && current.active !== key);
  const label = recording ? "Stop dictation" : "Dictate into comment";
  const seconds = Math.floor(rec.elapsed / 1000);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return <>
    <button
      ref={button}
      type="button"
      className={`note-mic${recording ? " recording" : ""}`}
      data-testid="voice-record"
      aria-label={label}
      title={label}
      aria-pressed={recording}
      disabled={rec.state === "asking" || (!recording && (busy || Boolean(failed) || another))}
      onPointerDown={(event) => {
        event.preventDefault();
        if (!recording) dismissKeyboard();
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        if (recording) { rec.stop(); return; }
        dismissKeyboard();
        target.current = id;
        set({ active: key, message: without(state.message, id) });
        onStart?.();
        void rec.start();
      }}
    >
      {recording ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" style={{ fill: "currentColor" }} /></svg> :
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" /></svg>}
    </button>
    {capturing || busy || failed || error ? (
      <div className={capturing ? "note-dictation-status active" : "note-dictation-status"} role="status" data-testid="dictation-status">
        {capturing ? <>
          <span className="note-listening">
            {recording ? <span className="note-rec-dot" style={{ transform: `scale(${1 + Math.min(1, rec.level) * .5})` }} /> : null}
            {recording ? <span>Listening {clock}</span> : <span>Allow the microphone…</span>}
          </span>
          <button type="button" className="note-dictation-cancel" data-testid="dictation-cancel" aria-label="Cancel dictation" title="Cancel dictation" onPointerDown={(event) => event.preventDefault()} onClick={() => {
            rec.cancel();
            if (state.active === key) set({ active: "" });
          }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
          <button type="button" className="note-dictation-stop" data-testid="dictation-stop" aria-label="Stop dictation" title="Stop dictation" disabled={!recording} onPointerDown={(event) => event.preventDefault()} onClick={() => rec.stop()}><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" style={{ fill: "currentColor", stroke: "none" }} /></svg></button>
        </> :
          busy ? "Transcribing…" :
          failed ? <>{failed.message} <button type="button" onClick={() => send(id, failed.blob)}>Retry</button><button type="button" onClick={() => set({ failed: without(state.failed, id) })}>Discard</button></> :
          <>{error}<button type="button" aria-label="Dismiss message" onClick={() => { rec.reset(); set({ message: without(state.message, id) }); }}>×</button></>}
      </div>
    ) : null}
  </>;
}
