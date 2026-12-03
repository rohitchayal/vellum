import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { applySuggestion, linkWorld, suggest, triggerAt, type LinkWorld, type Suggestion, type Trigger } from "../../shared/links";
import { listAllHighlights } from "../storage/db";
import { swallowGhostClick } from "../ghostClick";

// What a comment can point at, read from the Vault once and refreshed when entries change.
let cached: { world: LinkWorld; at: number } | null = null;
let loading: Promise<LinkWorld> | null = null;
if (typeof window !== "undefined") {
  window.addEventListener("vellum:synced", () => { cached = null; });
  window.addEventListener("vellum:vault-changed", () => { cached = null; });
}
export function loadLinkWorld(): Promise<LinkWorld> {
  if (cached && Date.now() - cached.at < 60_000) return Promise.resolve(cached.world);
  loading ??= listAllHighlights()
    .then((rows) => { const world = linkWorld(rows); cached = { world, at: Date.now() }; return world; })
    .finally(() => { loading = null; });
  return loading;
}
/** A card was saved or edited here: the next suggestion list reads the Vault again. */
export function linkWorldChanged() {
  cached = null;
}

type Field = HTMLTextAreaElement | HTMLInputElement;


type Bind = (fn: () => void) => Record<string, unknown>;

/**
 * Autocomplete for #tags and [[links]] in a comment box. Call `refresh` after each change or caret move,
 * let `onKeyDown` handle the keys first (it returns true when it used one), and render `list` near the field.
 */
export function useLinkSuggest({ value, setValue, field, excludeId, bind }: { value: string; setValue: (next: string) => void; field: RefObject<Field | null>; excludeId?: string; bind?: Bind }) {
  const [state, setState] = useState<{ trigger: Trigger; options: Suggestion[]; active: number } | null>(null);
  const world = useRef<LinkWorld | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => { void loadLinkWorld().then((next) => { world.current = next; }).catch(() => undefined); }, []);

  function refresh(text = valueRef.current, caret = field.current?.selectionStart ?? text.length) {
    const trigger = triggerAt(text, caret);
    if (!trigger) { if (state) setState(null); return; }
    const compute = (known: LinkWorld) => {
      const options = suggest(known, trigger, excludeId);
      setState(options.length ? { trigger, options, active: 0 } : null);
    };
    if (world.current) compute(world.current);
    void loadLinkWorld().then((known) => { world.current = known; if (triggerAt(valueRef.current, field.current?.selectionStart ?? valueRef.current.length)) compute(known); }).catch(() => undefined);
  }

  function choose(option: Suggestion) {
    if (!state) return;
    const next = applySuggestion(valueRef.current, state.trigger, option);
    setState(null);
    // Picked by touch: the list closes under the finger, so its follow-up click must not land on what moves there.
    const up = lastUp.current;
    if (up && performance.now() - up.at < 250 && up.touch) swallowGhostClick(up.x, up.y);
    pendingCaret.current = next;
    setValue(next.text);
  }

  // Put the caret after the inserted text as soon as React has written the new value (before the next key).
  const pendingCaret = useRef<{ text: string; caret: number } | null>(null);
  const lastUp = useRef<{ x: number; y: number; at: number; touch: boolean } | null>(null);
  useLayoutEffect(() => {
    const want = pendingCaret.current;
    const node = field.current;
    if (!want || !node || node.value !== want.text) return;
    pendingCaret.current = null;
    if (document.activeElement !== node) node.focus();
    try { node.setSelectionRange(want.caret, want.caret); } catch { /* some inputs refuse */ }
  });

  function onKeyDown(event: ReactKeyboardEvent): boolean {
    if (!state) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setState({ ...state, active: (state.active + step + state.options.length) % state.options.length });
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      choose(state.options[state.active]);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setState(null);
      return true;
    }
    return false;
  }

  const close = () => setState(null);
  const list: ReactNode = state ? (
    <ul className="link-suggest" onPointerUpCapture={(event) => { lastUp.current = { x: event.clientX, y: event.clientY, at: performance.now(), touch: event.pointerType !== "mouse" }; }} role="listbox" aria-label={state.trigger.kind === "tag" ? "Tags" : "Cards and concepts"} data-testid="link-suggest">
      {state.options.map((option, index) => {
        const pick = () => choose(option);
        const handlers = bind ? bind(pick) : { onClick: pick };
        return (
          <li key={`${option.kind}:${option.value}:${option.id || ""}`}>
            <button
              type="button"
              role="option"
              aria-selected={index === state.active}
              className={`suggest-${option.kind}${index === state.active ? " on" : ""}`}
              data-testid="suggestion"
              data-kind={option.kind}
              // Keep the keyboard up: the field must not lose focus when a suggestion is tapped.
              onPointerDown={(event) => event.preventDefault()}
              onMouseDown={(event) => event.preventDefault()}
              {...handlers}
            >
              <span className="suggest-mark" aria-hidden="true">{option.kind === "tag" ? "#" : option.kind === "card" ? "❝" : "◇"}</span>
              <span className="suggest-label">{option.kind === "tag" ? option.value : option.label}</span>
              {option.detail ? <span className="suggest-detail">{option.detail}</span> : null}
            </button>
          </li>
        );
      })}
    </ul>
  ) : null;

  return { refresh, onKeyDown, list, open: Boolean(state), close };
}
