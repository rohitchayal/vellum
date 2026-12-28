import type { ReactNode } from "react";
import { passageParagraphs } from "../../shared/passageText";

/** Saved highlight text, with each paragraph on its own block. */
export function PassageText({ text, mark }: { text: string; mark?: (text: string) => ReactNode }) {
  const parts = passageParagraphs(text);
  if (parts.length <= 1) return <>{mark ? mark(parts[0] ?? text) : (parts[0] ?? text)}</>;
  return (
    <>
      {parts.map((part, index) => (
        <span className="passage-para" key={index}>{mark ? mark(part) : part}</span>
      ))}
    </>
  );
}
