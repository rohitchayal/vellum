export type PopupPanel = "menu" | "note" | "ask" | "saved" | "selection" | "other";

/** Explicit iPad reader panels: a saved highlight never renders the collapsed compact composer. */
export function ipadPopupPanel(s: {
  ipad: boolean;
  saved: boolean;
  mode: "menu" | "open" | "ask";
  noteOpen: boolean;
  answer: boolean;
}): PopupPanel {
  if (!s.ipad) return "other";
  if (s.saved && s.mode === "menu") return "menu";
  if (s.saved && s.noteOpen) return "note";
  if (s.answer || (s.saved && s.mode === "ask")) return "ask";
  return s.saved ? "saved" : "selection";
}
