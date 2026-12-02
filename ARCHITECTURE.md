# Vellum — architecture proposal

Status: proposal for the real build. The screens in `mockup/` are a static visual mockup. Nothing here opens an EPUB, stores a library, or calls a model.

Vellum is a local-first EPUB reader with a calm companion beside the page. The first job of the real build is speed: opening a book and turning a page should feel like they have no cost. The companion is allowed to wait on the network. The page is not.

## Recommendation

Build a thin reader, not a wrapper around a full reading system.

- Parse the EPUB off the main thread and keep the bytes in the browser.
- Paginate the current chapter with CSS multi-column, which is what Apple Books, Kindle, Readium, and foliate-js all use for reflowable books.
- Turn pages by moving an already-laid-out strip. Do not reflow on a turn.
- Remember a character offset inside the chapter, and draw highlights with the CSS Custom Highlight API so marks never change pagination.
- Stream Gemini from a small same-origin server. The browser never sees the key.

Vite, React, and TypeScript for the client. A Hono server on Node for the companion and, in production, the static files. One process, one Dockerfile.

## Why not the existing libraries

Compared in November 2026.

| | Speed | Pagination | Location | Maintenance | Fit for this app |
| --- | --- | --- | --- | --- | --- |
| epub.js | Poor. `locations.generate()` on War and Peace is on the order of tens of seconds. | CSS columns, inside a heavy rendition. | CFI, but the location index is the slow part. | Largely unmaintained upstream. | No. The location pass alone breaks the speed budget. |
| @likecoin/epub-ts | Much better. Same API, typed, and the location pass drops from ~43s to ~160ms on that book. Bundle roughly half of epub.js. | Still the epub.js column model. | CFI. | Active fork. | A reasonable engine if we did not want to own the open path. Still a large rendition, and still no worker/storage story. |
| foliate-js | Good parse, slow layout on long chapters with heavy markup. The author describes the paginator as simple and, like epub.js, limited by CSS columns. | CSS columns. Standalone paginator. Anchors to a Range, element, or fraction across resize. Bisect to find the visible range, which is more accurate than epub.js. | Real EPUB CFI. Overlays for highlights. | Actively maintained, used in production by Foliate. The package itself warns that the API is unstable. | Closest off-the-shelf reader. Wrong thing to depend on: unstable API, and it lays out more than we need to show the first page. |
| Readium ts-toolkit | Fine once a manifest exists. Opening a raw file is not its job. | CSS columns via Readium CSS. Virtualize to the next resource only. | Readium locators and a positions list. | Production, used by Thorium Web. | Wrong shape. It wants a Web Publication Manifest and a positions list served to it. It does not open a local EPUB by itself, and RTL, vertical writing, and fixed-layout are incomplete. |

The useful idea in all four is the same: reflowable pages are CSS columns, and the reading system owns the root, the column size, and the font metrics. We should take that model and leave the frameworks.

## How the fast path works

1. **Upload.** Read the file, hash it, and write the original bytes to the Origin Private File System. Parse in a worker (`fflate`, which unzips a multi-megabyte book in tens of milliseconds). Persist only the index in IndexedDB: title, author, spine, contents, per-chapter character counts, cover, colors, progress, highlights, settings. The library paints from that index and never opens the zip.
2. **Open.** Paint the reader chrome from the index on the same turn as the click. The worker unzips the current chapter and its images. Inject sanitized HTML into a sandboxed iframe. Do not parse the rest of the book before first paint.
3. **Paginate.** The iframe viewport is one page. The chapter is a single column strip:

   `pages = round((scrollWidth + gap) / (columnWidth + gap))`

   A page turn assigns `scrollLeft`. That is a compositor move. Cache the page count for the tuple of chapter, viewport, font size, and theme. Prefetch the next chapter’s HTML while the reader is still. Do not prefetch the whole book.
4. **Long chapters.** Some public-domain files are one document. CSS columns get slow and, on WebKit, unhappy past a few dozen kilobytes of HTML. Split those on block boundaries into windows of about 20,000 characters, lay out one window, and build the next window before the reader reaches it. Random access still works because the locator is a character offset, not a page number.
5. **Place.** Store `{ spineIndex, charOffset }`. On restore, lay out, then put the caret at that offset and scroll the column that contains it. A raw scroll offset breaks the moment the type size changes. A character offset does not. This is the Kindle model (locations are character counts). Apple Books does the same thing in spirit: it keeps a text anchor across reflow, not a pixel.
6. **Highlights.** A highlight is a character range. Paint it with the CSS Custom Highlight API (`CSS.highlights` / `::highlight`), which does not touch the DOM and so does not change column breaks. It is supported in current Safari and Chromium. If it is missing, draw rects in an overlay with `pointer-events: none`, which is what Readium’s navigator does.
7. **Selection.** Chips are chosen from the selection locally, on `mouseup` / `touchend`, with no network. One word and many words are two fixed lists. The panel opens with the answer streaming. Saving the selection writes the character range next to the other highlights.
8. **Companion request.** `POST /api/companion` with the title, author, chapter, the selection, a short window of surrounding text, and the chip or the free-form question. The server builds the prompt, caps the passage length, and streams the configured model (default `gemini-3.8-flash`, override `VELLUM_GEMINI_MODEL`) from `streamGenerateContent?alt=sse` with `thinkingConfig.thinkingLevel` set to `LOW` (override `VELLUM_GEMINI_THINKING`; a number sets `thinkingBudget`; a rejected setting is retried once without it). Answers are rendered through `plainAnswer()` to drop stray markdown. The key is `VELLUM_GEMINI_API_KEY`, falling back to `GEMINI_API_KEY`. Missing key, 429, and upstream errors become a single calm sentence in the panel.

December 2026: the default moved from `gemini-3.5-flash-lite` to the regular Flash model, `gemini-3.8-flash`, for better grounded answers. It stays configurable; keep the thinking level minimal unless answers come back shallow.

## What we would not build

- Accounts, sync, or a server-side library. The book stays on the device.
- DRM, fixed-layout, vertical writing. Detect `META-INF/encryption.xml` and say the file is locked.
- A location index for the whole book up front. That is the trap in epub.js.
- Publisher CSS. Override type, measure, and color so pagination is predictable and the three themes are real. Images stay.

## Shape of the code

- `formats/` with an EPUB parser behind a small format interface, so a later format is another parser, not a rewrite.
- `storage/` for OPFS bytes and the IndexedDB index.
- A worker that owns the unzipped book for the session and answers `read(path)`.
- Reader engine kept separate from React: given a document and a box, it reports page count, turns, and the character offset at the caret.
- Prompt builder as a pure function with unit tests. The chip lists live next to it.
- Vitest for parse, locator math, and prompts. Playwright on Chromium and WebKit, desktop and iPhone, against a few real public-domain EPUBs including one large one.

## Speed budget for the real build

- Library from IndexedDB: under 50ms after the shell.
- First page of a normal chapter, warm: under 200ms. Cold open of a multi-megabyte EPUB: under 500ms.
- Page turn once the chapter is laid out: one frame.
- Chips: the same turn as the selection.
- First token of an answer: the network’s problem. The panel is already open.

## Deployment

One Node service. It serves the built client and `/api/companion`. `pnpm build` then `node` the bundled server. A multi-stage Dockerfile is enough for a small Linux VPS or Railway. No database.

## Reading companion, Vault and articles (December 2026)

The goal is immersion: questions are asked where you read, answers appear next to the line, and anything worth keeping becomes a linked note.

### Selection → questions → inline answer

- Selecting text (mouse, or iOS touch selection followed through `selectionchange`) opens a small popover anchored to the selection: below it on phones (iOS draws its own menu above), above or below on desktop depending on room. It re-positions as the answer streams in.
- The popover offers a few fixed questions (`shared/chips.ts`). One word: Meaning, Synonyms. A passage: What is the author saying?, Explain simply, Learn more, Example. Plus Save to Vault.
- Nothing is sent before a tap. Meaning and Synonyms try the offline dictionary first and only fall back to the AI when it has no entry.
- Tapping the page, Escape, a page turn or a chapter change closes the popover.

### What one tap sends (cost)

`POST /api/companion` carries, per tap:

1. the selection,
2. a window of the chapter's text around it, about 900 words before and 600 after, with the selection marked `⟦…⟧` (`contextWindow` in `shared/prompts.ts`), and
3. a short "story so far": one cached ~70-word summary per earlier chapter, up to the last eight.

Chapter summaries are made on demand by `POST /api/summary`, once per chapter, after a tap, in the background (`src/reader/context.ts`), and stored in IndexedDB (`summaries` store). The tap never waits on them; only finished, earlier chapters are summarised, so they never spoil what is ahead. The server caches answers and summaries in memory as well.

**Perceived latency.** Nothing reaches Gemini before a tap. On selection the client (1) POSTs `/api/warm`, which opens the server's keep-alive (HTTP/2-capable, undici) connection to Gemini with a bare `HEAD /`, no key and no prompt, at most every 30 s; (2) builds the context window and story-so-far so the tap only sends; (3) for a single word, loads the dictionary page. On tap the popover shows a quiet typing cue at once; Meaning shows the offline dictionary line (with part of speech) immediately and streams one sentence of in-passage nuance after it. The SSE response sends `: open` first, `cache-control: no-cache, no-transform`, `x-accel-buffering: no`, no compression, one event per upstream chunk. Chips route per model (`VELLUM_GEMINI_MODELS`): a benchmark of 14 recorded taps over two passes gave median time to first token gemini-3.5-flash-lite 0.5 s, gemini-3.6-flash 0.9 s, gemini-3.8-flash 2.4 s (p90 5.2 s); lite held quality for Meaning, Explain simply and Example, a regular Flash keeps the interpretive chips. Live on three browsers (39 taps) the app shows the first AI word after a median 0.58 s (Meaning's dictionary line after ~1 ms), against about 3.2–3.6 s before. Connection warming itself saves only ~50 ms from this box; the model is the cost.

Measured live on gemini-3.8-flash (Dec 2026, 55 taps over three rounds): about 2.3k–2.6k input tokens per tap in Pride and Prejudice Chapter VII (median 2.5k, with the story so far), 0.7k–0.8k on a short web essay, 30–90 output tokens, no thinking tokens at `LOW`. A chapter summary is about 5.3k–5.6k input and 75–110 output tokens, once per chapter. Time to first token had a median of about 3 s (range 1.5–14.6 s), and the total had a median of about 3.5 s. The server logs `[ai] kind model=… est_in=… in=… out=… thoughts=… first=… total=…` per request in development or with `VELLUM_LOG_TOKENS=1`, and returns the usage in the final SSE event and the summary JSON.

Whole-book questions later: `CompanionRequest` has `bookId` and `contextMode` ("window" today). A "book" mode can upload the book once to Gemini context caching (`cachedContents`, keyed by `bookId` and a content hash) and reference it per question, without changing the client shape.

### Vault

- Every highlight is a Vault item (`shared/vault.ts`): quote, source (title, author, kind, URL for articles), location (spine index and href, character offsets in the chapter's text, a CFI-style string `epubcfi(/6/2n!/4,:start,:end)`, plus 48 characters of prefix and suffix context), time, optional note, optional saved AI answer.
- Stored in IndexedDB next to books. Offsets are chapter-wide, so long chapters split into layout windows still resolve.
- Jump back: `/read/<book>?hl=<id>` opens the book, re-finds the passage (exact offsets if they still hold the quote, otherwise the best quote match by context, whitespace tolerant), lays out the window that holds it, turns to the column that holds its first line box and flashes it with a second Custom Highlight (`vellum-flash`). The `hl` parameter is removed afterwards so a reload resumes normally.
- Search: MiniSearch (MIT) over quote, note, saved answer, title, author and chapter, with prefix and light fuzzy matching. Indexing a few thousand items takes milliseconds.
- Export: one Markdown page per source with YAML front matter and an outline block per highlight (quote, location, link back, note, saved answer, date as a `[[YYYY-MM-DD]]` journal link). Logseq and Obsidian both read it. All sources export as a zip of `pages/*.md`. Logseq's highlight-to-block idea is borrowed; no Logseq (AGPL) code is used.

### Articles

`POST /api/article` fetches a page server-side (http/https only, public addresses only, redirects re-checked, 12 s timeout, 5 MB cap), extracts the article with @mozilla/readability (Apache-2.0) on linkedom (ISC), absolutises links and images, strips anything active and returns clean HTML. The client stores it in OPFS (IndexedDB fallback) as a one-chapter "book" with `kind: "article"`, so it opens in the same reader with the same questions, Vault and jump-back, and stays readable offline.
