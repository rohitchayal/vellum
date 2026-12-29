import { useEffect, useRef, useState } from "react";
import { MAX_MS } from "./notes";

export type RecorderState = "idle" | "asking" | "recording" | "denied" | "unsupported" | "error";
export type Recording = { blob: Blob; ms: number };

/** The container this browser records best: MP4/AAC on Apple devices (what iPhone Safari gives), WebM/Opus elsewhere. */
export function pickMime(): string {
  const Recorder = window.MediaRecorder;
  if (!Recorder?.isTypeSupported) return "";
  const apple = /Apple/.test(navigator.vendor || "");
  const order = apple ? ["audio/mp4", "audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/webm"] : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return order.find((type) => Recorder.isTypeSupported(type)) || "";
}

/**
 * Record from the microphone. Permission is asked only inside start(), which must be called from a tap.
 * Stops by itself at five minutes. A live level drives the recording indicator.
 */
export function useRecorder(onDone: (recording: Recording) => void, options: { finishOnUnmount?: boolean } = {}) {
  const [state, setState] = useState<RecorderState>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [capped, setCapped] = useState(false);
  const parts = useRef<{ recorder?: MediaRecorder; stream?: MediaStream; chunks: Blob[]; started: number; timer?: number; frame?: number; audio?: AudioContext; discard?: boolean }>({ chunks: [], started: 0 });
  const done = useRef(onDone);
  const generation = useRef(0);
  done.current = onDone;
  const mounted = useRef(true);
  const finishOnUnmount = useRef(Boolean(options.finishOnUnmount));
  finishOnUnmount.current = Boolean(options.finishOnUnmount);

  function cleanup() {
    const now = parts.current;
    window.clearInterval(now.timer);
    if (now.frame) cancelAnimationFrame(now.frame);
    now.stream?.getTracks().forEach((track) => track.stop());
    void now.audio?.close().catch(() => undefined);
    parts.current = { chunks: [], started: 0 };
    setLevel(0);
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      parts.current.discard = !finishOnUnmount.current;
      if (parts.current.recorder?.state === "recording") parts.current.recorder.stop();
      else cleanup();
    };
  }, []);

  async function start() {
    if (state === "asking" || state === "recording") return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { setState("unsupported"); return; }
    const attempt = ++generation.current;
    setCapped(false);
    setElapsed(0);
    setState("asking");
    // AudioContext must be made inside the tap on iOS, before any await.
    let audio: AudioContext | undefined;
    try { audio = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)(); } catch { audio = undefined; }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      void audio?.close().catch(() => undefined);
      if (attempt !== generation.current) return;
      setState(error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError") ? "denied" : "error");
      return;
    }
    // The note closed or the reader cancelled while the browser was asking for the microphone.
    if ((finishOnUnmount.current && !mounted.current) || attempt !== generation.current) {
      stream.getTracks().forEach((track) => track.stop());
      void audio?.close().catch(() => undefined);
      return;
    }
    const mime = pickMime();
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 64_000 } : undefined);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      setState("unsupported");
      return;
    }
    const now = parts.current;
    now.recorder = recorder;
    now.stream = stream;
    now.chunks = [];
    now.audio = audio;
    recorder.ondataavailable = (event) => { if (event.data?.size) now.chunks.push(event.data); };
    recorder.onstop = () => {
      const ms = Date.now() - now.started;
      const blob = new Blob(now.chunks, { type: recorder.mimeType || mime || now.chunks[0]?.type || "audio/webm" });
      const discard = now.discard;
      cleanup();
      setState("idle");
      if (!discard && blob.size) done.current({ blob, ms });
    };
    recorder.start(1000);
    now.started = Date.now();
    setState("recording");
    now.timer = window.setInterval(() => {
      const ms = Date.now() - now.started;
      setElapsed(ms);
      if (ms >= MAX_MS && recorder.state === "recording") { setCapped(true); recorder.stop(); }
    }, 250);
    // A live level, so it is obvious the microphone hears you.
    try {
      if (audio) {
        if (audio.state === "suspended") await audio.resume().catch(() => undefined);
        const analyser = audio.createAnalyser();
        analyser.fftSize = 512;
        audio.createMediaStreamSource(stream).connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        let last = 0;
        const tick = (time: number) => {
          if (time - last > 80) {
            last = time;
            analyser.getByteTimeDomainData(data);
            let sum = 0;
            for (const value of data) sum += ((value - 128) / 128) ** 2;
            setLevel(Math.min(1, Math.sqrt(sum / data.length) * 4));
          }
          now.frame = requestAnimationFrame(tick);
        };
        now.frame = requestAnimationFrame(tick);
      }
    } catch {
      /* the level is a nicety */
    }
  }

  function stop() {
    const recorder = parts.current.recorder;
    if (recorder?.state === "recording") recorder.stop();
  }

  function cancel() {
    generation.current++;
    const recorder = parts.current.recorder;
    if (recorder?.state === "recording") { parts.current.discard = true; recorder.stop(); } else { cleanup(); setState("idle"); }
  }

  const reset = () => setState("idle");
  return { state, elapsed, level, capped, start, stop, cancel, reset };
}

export type RecorderApi = ReturnType<typeof useRecorder>;
