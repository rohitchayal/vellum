import { useState } from "react";
import { MARGIN_SIZE_MAX, MARGIN_SIZE_MIN, type MarginSpacing, type MarginText } from "../../shared/margins";

export const MARGIN_LOCK_NOTE = "Once you write notes, text size and spacing for margin mode are locked for this book, so your handwriting stays next to the right words.";

const SPACING_LABEL: Record<MarginSpacing, string> = { compact: "Compact", normal: "Normal", relaxed: "Relaxed", loose: "Loose" };

/**
 * Margin mode's text for this book: size and line spacing, set before any note is written (the page behind shows
 * each change live). Saving asks once more, because notes lock it. With notes in the book it only explains the lock.
 */
export function MarginSetup({ text, locked, onPreview, onSave, onClose }: {
  text: MarginText;
  /** The book has handwritten notes: nothing can change. */
  locked: boolean;
  /** Show a choice on the page behind (not kept yet). */
  onPreview: (text: MarginText) => void;
  onSave: (text: MarginText) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<MarginText>(text);
  const [confirming, setConfirming] = useState(false);
  const pick = (next: MarginText) => { setDraft(next); onPreview(next); };
  return (
    <section className="settings margin-setup" role="dialog" aria-label="Margin mode text" data-testid="margin-setup" data-locked={locked ? "1" : undefined}>
      <header className="margin-setup-head">
        <h2>Margin mode text</h2>
        <button type="button" className="icon-close" aria-label="Close" data-testid="margin-setup-close" onClick={onClose}>×</button>
      </header>
      {locked ? (
        <>
          <p className="margin-setup-note" data-testid="margin-setup-locked">This book has handwritten notes, so its margin-mode text is locked: size {text.size}, {SPACING_LABEL[text.spacing].toLowerCase()} spacing. {MARGIN_LOCK_NOTE}</p>
          <fieldset disabled className="margin-setup-controls">
            <Controls draft={text} pick={() => undefined} />
          </fieldset>
          <div className="margin-setup-actions"><button type="button" className="primary" onClick={onClose}>Done</button></div>
        </>
      ) : confirming ? (
        <>
          <p className="margin-setup-note strong" data-testid="margin-setup-confirm">{MARGIN_LOCK_NOTE}</p>
          <p className="margin-setup-note">Size {draft.size}, {SPACING_LABEL[draft.spacing].toLowerCase()} spacing. You can still change it until you write your first note.</p>
          <div className="margin-setup-actions">
            <button type="button" className="quiet" data-testid="margin-setup-back" onClick={() => setConfirming(false)}>Back</button>
            <button type="button" className="primary" data-testid="margin-setup-save" onClick={() => onSave(draft)}>Keep these</button>
          </div>
        </>
      ) : (
        <>
          <p className="margin-setup-note">The column is narrower in margin mode. Choose the size and spacing to write beside; the page behind shows them.</p>
          <div className="margin-setup-controls">
            <Controls draft={draft} pick={pick} />
          </div>
          <div className="margin-setup-actions">
            <button type="button" className="primary" data-testid="margin-setup-next" onClick={() => setConfirming(true)}>Use these</button>
          </div>
        </>
      )}
    </section>
  );
}

function Controls({ draft, pick }: { draft: MarginText; pick: (next: MarginText) => void }) {
  return (
    <>
      <div className="set-row size-row">
        <button type="button" className="step" aria-label="Smaller text" disabled={draft.size <= MARGIN_SIZE_MIN} onClick={() => pick({ ...draft, size: draft.size - 1 })}><span style={{ fontSize: 13 }}>A</span></button>
        <input type="range" min={MARGIN_SIZE_MIN} max={MARGIN_SIZE_MAX} step={1} value={draft.size} aria-label="Size of the text in margin mode" data-testid="margin-size"
          onChange={(event) => pick({ ...draft, size: Number(event.target.value) })}
          style={{ "--fill": `${((draft.size - MARGIN_SIZE_MIN) / (MARGIN_SIZE_MAX - MARGIN_SIZE_MIN)) * 100}%` } as React.CSSProperties} />
        <button type="button" className="step" aria-label="Larger text" disabled={draft.size >= MARGIN_SIZE_MAX} onClick={() => pick({ ...draft, size: draft.size + 1 })}><span style={{ fontSize: 19 }}>A</span></button>
        <output className="set-value" data-testid="margin-size-value">{draft.size}</output>
      </div>
      <div className="seg" role="radiogroup" aria-label="Margin line spacing">
        {(Object.keys(SPACING_LABEL) as MarginSpacing[]).map((id) => (
          <button key={id} type="button" role="radio" aria-checked={draft.spacing === id} className={draft.spacing === id ? "on" : ""} data-testid={`margin-spacing-${id}`} onClick={() => pick({ ...draft, spacing: id })}>{SPACING_LABEL[id]}</button>
        ))}
      </div>
    </>
  );
}
