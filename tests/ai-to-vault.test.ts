import { describe, expect, it } from "vitest";
import {
  appendAiClip,
  groupBySource,
  sourceMarkdown,
  tagsOf,
  updateAiClip,
  writing,
  type AiClip,
  type VaultItem,
} from "../shared/vault";
import { createIndex, docOf, search } from "../src/vault/search";

function baseHighlight(overrides: Partial<VaultItem> = {}): VaultItem {
  return {
    id: "hl-1",
    bookId: "book-stoner",
    spineIndex: 11,
    start: 100,
    end: 196,
    text: "He returned to his classroom the next morning, and the quiet work before him seemed enough.",
    chapterTitle: "Chapter XII",
    sourceTitle: "Stoner",
    sourceAuthor: "John Williams",
    sourceKind: "book",
    createdAt: 1700000000000,
    ...overrides,
  };
}

describe("AI-to-Vault clips", () => {
  it("appends multiple aiClips chronologically while preserving existing note and prior clips", () => {
    const start = baseHighlight({ note: "My initial reflection on Stoner." });
    const c1: AiClip = {
      id: "clip-1",
      text: "Stoner finds meaning in the daily act of teaching, even without recognition.",
      note: "A reminder to value the work itself.",
      createdAt: 1700000100000,
    };
    const c2: AiClip = {
      id: "clip-2",
      text: "His persistence is a quiet choice: he keeps doing the work because it matters.",
      note: "Persistence does not have to be loud. #craft",
      createdAt: 1700000460000,
    };

    const after1 = appendAiClip(start, c1, 1700000100000);
    const after2 = appendAiClip(after1, c2, 1700000460000);

    expect(after2.note).toBe("My initial reflection on Stoner.");
    expect(after2.aiClips).toHaveLength(2);
    expect(after2.aiClips?.map((c) => c.id)).toEqual(["clip-1", "clip-2"]);
    expect(after2.aiClips?.[0].createdAt).toBeLessThan(after2.aiClips![1].createdAt);
    expect(tagsOf(...writing(after2))).toContain("craft");
  });

  it("updates a clip's text and note inline without disturbing other clips", () => {
    const item = baseHighlight({
      aiClips: [
        { id: "clip-1", text: "Original AI text", note: "Original note", createdAt: 1000 },
        { id: "clip-2", text: "Second AI text", createdAt: 2000 },
      ],
    });

    const editedText = updateAiClip(item, "clip-1", { text: "Refined AI text" }, 3000);
    expect(editedText.aiClips?.[0].text).toBe("Refined AI text");
    expect(editedText.aiClips?.[0].note).toBe("Original note");
    expect(editedText.aiClips?.[1]).toEqual(item.aiClips?.[1]);

    const editedNote = updateAiClip(editedText, "clip-2", { note: "Added comment #mental-models" }, 4000);
    expect(editedNote.aiClips?.[1].note).toBe("Added comment #mental-models");

    const clearedNote = updateAiClip(editedNote, "clip-1", { note: "   " }, 5000);
    expect(clearedNote.aiClips?.[0].note).toBeUndefined();
    expect(clearedNote.aiClips?.[0].text).toBe("Refined AI text");
  });

  it("indexes aiClips text, comments, and tags in Vault search", () => {
    const item = baseHighlight({
      id: "hl-search",
      aiClips: [
        {
          id: "clip-s1",
          text: "Inversion means starting with what would cause failure, then working backward.",
          note: "Apply this before our next launch #decision-making",
          createdAt: 1700000200000,
        },
      ],
    });

    const index = createIndex();
    index.add(docOf(item, "Poor Charlie's Almanack", "Charlie Munger"));

    expect(search(index, "inversion").map((h) => h.id)).toContain("hl-search");
    expect(search(index, "launch").map((h) => h.id)).toContain("hl-search");
    expect(search(index, "decision-making").map((h) => h.id)).toContain("hl-search");
  });

  it("exports aiClips and standalone page-level AI notes cleanly to Markdown", () => {
    const passageItem = baseHighlight({
      note: "Core theme",
      aiClips: [
        {
          id: "clip-m1",
          text: "Stoner finds meaning in teaching.",
          note: "Value the work itself.",
          createdAt: 1700000100000,
        },
      ],
    });

    const standaloneItem = baseHighlight({
      id: "hl-standalone",
      start: 420,
      end: 420,
      text: "",
      chapterTitle: "Talk 1",
      sourceTitle: "Poor Charlie's Almanack",
      bookId: "book-charlie",
      aiClips: [
        {
          id: "clip-m2",
          text: "Inversion means starting with what would cause failure.",
          note: "Use before launch.",
          createdAt: 1700000200000,
        },
      ],
    });

    const sources = groupBySource([passageItem, standaloneItem]);
    const stonerSource = sources.find((s) => s.id === "book-stoner")!;
    const charlieSource = sources.find((s) => s.id === "book-charlie")!;

    const stonerMd = sourceMarkdown(stonerSource, "https://vellum.example");
    expect(stonerMd).toContain("- > He returned to his classroom");
    expect(stonerMd).toContain("  - Note: Core theme");
    expect(stonerMd).toContain("  - AI: Stoner finds meaning in teaching.");
    expect(stonerMd).toContain("    - Note: Value the work itself.");

    const charlieMd = sourceMarkdown(charlieSource, "https://vellum.example");
    expect(charlieMd).toContain("- AI note");
    expect(charlieMd).not.toContain("- > \n");
    expect(charlieMd).toContain("  - AI: Inversion means starting with what would cause failure.");
    expect(charlieMd).toContain("    - Note: Use before launch.");
  });
});
