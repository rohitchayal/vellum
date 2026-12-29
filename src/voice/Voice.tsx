import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { VoiceNote } from "../../shared/vault";
import { linkWorldChanged, useLinkSuggest } from "../vault/LinkSuggest";
import { duration, editTranscript, MAX_MS, transcribe, voiceUrl } from "./notes";
import type { RecorderApi } from "./useRecorder";

export const micIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="8.6" y="2.6" width="6.8" height="11.6" rx="3.4" /><path d="M5.4 11.2a6.6 6.6 0 0 0 13.2 0" /><path d="M12 17.8v3.4" /></svg>
);

/** While recording: a pulsing dot, the time, a live level, Stop and Discard. Also the permission and error states. */
export function RecordingBar({ rec, compact = false, bind }: { rec: RecorderApi; compact?: boolean; bind?: (handler: () => void) => Record<string, unknown> }) {
  const on = (handler: () => void) => (bind ? bind(handler) : { onClick: handler });
  if (rec.state === "idle") return null;
  if (rec.state === "denied" || rec.state === "unsupported" || rec.state === "error") {
    return (
      <div className={compact ? "rec rec-compact rec-problem" : "rec rec-problem"} role="alert" data-testid="rec-problem">
        <span className="rec-problem-text">
          {rec.state === "denied"
            ? "The microphone is off for Vellum. Allow it in Settings › Safari › Microphone (or your browser's site settings), then try again."
            : rec.state === "unsupported"
              ? "This browser cannot record audio."
              : "The microphone could not start. Is another app using it?"}
        </span>
        <button type="button" className="quiet" {...on(rec.reset)}>OK</button>
      </div>
    );
  }
  const bars = [0.55, 0.8, 1, 0.8, 0.55];
  return (
    <div className={compact ? "rec rec-compact" : "rec"} role="status" aria-live="polite" data-testid="recording" data-state={rec.state}>
      <span className={rec.state === "recording" ? "rec-dot live" : "rec-dot"} aria-hidden="true" />
      <span className="rec-label">{rec.state === "asking" ? "Allow the microphone…" : "Recording"}</span>
      <span className="rec-level" aria-hidden="true">
        {bars.map((weight, index) => <i key={index} style={{ transform: `scaleY(${0.18 + Math.min(1, rec.level * weight * 1.6) * 0.82})` }} />)}
      </span>
      <span className="rec-time" data-testid="rec-time">{duration(rec.elapsed)}<span className="rec-max"> / {duration(MAX_MS)}</span></span>
      <button type="button" className="rec-discard" data-testid="rec-cancel" aria-label="Discard recording" {...on(rec.cancel)}>Discard</button>
      <button type="button" className="rec-stop" data-testid="rec-stop" aria-label="Stop and keep" disabled={rec.state !== "recording"} {...on(rec.stop)}>
        <span className="rec-stop-square" aria-hidden="true" />
        <span className="rec-stop-label">Stop</span>
      </button>
    </div>
  );
}

/** Play a voice note: play/pause, a scrubbable bar, the time. Loads the audio only when played. */
export function VoicePlayer({ cardId, voice, compact = false }: { cardId: string; voice: VoiceNote; compact?: boolean }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [total, setTotal] = useState(voice.ms);
  const [problem, setProblem] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => () => { audio.current?.pause(); audio.current = null; }, []);
  useEffect(() => { setTotal(voice.ms); }, [voice.ms]);

  async function ensure(): Promise<HTMLAudioElement | null> {
    if (audio.current) return audio.current;
    setLoading(true);
    const url = await voiceUrl(cardId, voice).catch(() => null);
    setLoading(false);
    if (!url) { setProblem("The recording is not on this device yet, and the server cannot be reached."); return null; }
    const element = new Audio();
    element.preload = "auto";
    element.src = url;
    element.ontimeupdate = () => setPosition(element.currentTime * 1000);
    element.onloadedmetadata = () => { if (Number.isFinite(element.duration) && element.duration > 0) setTotal(element.duration * 1000); };
    element.onended = () => { setPlaying(false); setPosition(0); };
    element.onpause = () => setPlaying(false);
    element.onplay = () => setPlaying(true);
    element.onerror = () => { setPlaying(false); setProblem(voice.mime.includes("webm") ? "This recording (WebM) cannot play in this browser. It plays on a laptop." : "This recording cannot play in this browser."); };
    audio.current = element;
    return element;
  }

  async function toggle() {
    setProblem("");
    const element = await ensure();
    if (!element) return;
    if (!element.paused) { element.pause(); return; }
    try {
      await element.play();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setProblem("This recording cannot play in this browser.");
    }
  }

  async function seek(event: React.PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    const element = await ensure();
    if (!element) return;
    const length = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : total / 1000;
    element.currentTime = share * length;
    setPosition(share * length * 1000);
  }

  const share = total ? Math.min(1, position / total) : 0;
  return (
    <div className={compact ? "player compact" : "player"} data-testid="voice-player" data-playing={playing ? "true" : "false"}>
      <button type="button" className="player-play" data-testid="voice-play" aria-label={playing ? "Pause voice note" : "Play voice note"} onClick={() => void toggle()}>
        {loading ? <span className="player-spin" aria-hidden="true" /> : playing ? (
          <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="5.5" y="4.5" width="3" height="11" rx="1" /><rect x="11.5" y="4.5" width="3" height="11" rx="1" /></svg>
        ) : (
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 4.6v10.8a.6.6 0 0 0 .9.5l8.3-5.4a.6.6 0 0 0 0-1L7.9 4.1a.6.6 0 0 0-.9.5Z" /></svg>
        )}
      </button>
      <div className="player-track" data-testid="voice-track" onPointerDown={(event) => void seek(event)} role="slider" aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(total / 1000)} aria-valuenow={Math.round(position / 1000)}>
        <span className="player-fill" style={{ transform: `scaleX(${share})` }} />
      </div>
      <span className="player-time" data-testid="voice-time">{playing || position ? `${clock(position)} / ` : ""}{duration(total)}</span>
      {problem ? <span className="player-problem" role="alert" data-testid="voice-problem">{problem}</span> : null}
    </div>
  );
}

/** A play position: whole seconds elapsed (a length, by contrast, never reads 0:00). */
function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** A card's voice note: the player and the transcript (tags and [[links]] work as in comments; editable). */
export function VoiceBlock({ cardId, voice, renderText, excludeId, inComment = false, deleteAction, playerOnly = false }: { cardId: string; voice: VoiceNote; renderText: (text: string) => ReactNode; excludeId?: string; inComment?: boolean; deleteAction?: ReactNode; playerOnly?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(voice.transcript);
  const field = useRef<HTMLTextAreaElement>(null);
  const suggest = useLinkSuggest({ value: draft, setValue: setDraft, field, excludeId });

  useEffect(() => { if (!editing) setDraft(voice.transcript); }, [voice.transcript, editing]);
  // Grow with the transcript (up to a screenful) so it reads whole while being corrected.
  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight + 2, Math.round(window.innerHeight * 0.55))}px`;
  }, [draft, editing]);

  async function save() {
    await editTranscript(cardId, draft);
    linkWorldChanged();
    setEditing(false);
  }

  return (
    <div className={"voice-block" + (deleteAction ? " voice-block-deletable" : "") + (playerOnly ? " voice-block-player" : "")} data-testid="voice-block" data-state={voice.state}>
      <VoicePlayer cardId={cardId} voice={voice} />
      {inComment ? null : editing ? (
        <div className="voice-edit">
          <textarea
            ref={field}
            autoFocus
            onFocus={(event) => { const end = event.currentTarget.value.length; event.currentTarget.setSelectionRange(end, end); }}
            className="voice-field"
            data-testid="voice-field"
            aria-label="Transcript"
            rows={3}
            value={draft}
            onChange={(event) => { setDraft(event.target.value); suggest.refresh(event.target.value, event.target.selectionStart ?? undefined); }}
            onSelect={() => suggest.refresh()}
            onBlur={() => suggest.close()}
            onKeyDown={(event) => {
              if (suggest.onKeyDown(event)) return;
              if (event.key === "Escape") { event.preventDefault(); setEditing(false); setDraft(voice.transcript); }
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save(); }
            }}
          />
          {suggest.list}
          <div className="voice-edit-actions">
            <button type="button" className="quiet" onClick={() => { setEditing(false); setDraft(voice.transcript); }}>Cancel</button>
            <button type="button" className="inbox-primary" data-testid="voice-save" onClick={() => void save()}>Save transcript</button>
          </div>
        </div>
      ) : voice.state === "transcribing" && !voice.transcript ? (
        <p className="voice-transcribing" data-testid="voice-transcribing"><span className="scan-dot" /> Transcribing…</p>
      ) : (
        <>
          {voice.transcript ? <p className="voice-text" data-testid="voice-transcript">{renderText(voice.transcript)}</p> : null}
          {voice.state === "failed" ? <p className="voice-error" role="alert" data-testid="voice-error">{voice.error || "Not transcribed yet."}</p> : null}
          <div className="voice-actions">
            {voice.state === "failed" ? <button type="button" className="quiet strong" data-testid="voice-retry" onClick={() => void transcribe(cardId)}>Try again</button> : null}
            <button type="button" className="quiet" data-testid="voice-edit" onClick={() => setEditing(true)}>{voice.transcript ? "Edit transcript" : "Type it"}</button>
          </div>
        </>
      )}
      {deleteAction}
    </div>
  );
}
