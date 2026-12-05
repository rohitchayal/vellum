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
- Search: see "Vault search" below.
- Export: one Markdown page per source with YAML front matter and an outline block per highlight (quote, location, link back, note, saved answer, date as a `[[YYYY-MM-DD]]` journal link). Logseq and Obsidian both read it. All sources export as a zip of `pages/*.md`. Logseq's highlight-to-block idea is borrowed; no Logseq (AGPL) code is used.

### Articles

`POST /api/article` fetches a page server-side (http/https only, public addresses only, redirects re-checked, 12 s timeout, 5 MB cap), extracts the article with @mozilla/readability (Apache-2.0) on linkedom (ISC), absolutises links and images, strips anything active and returns clean HTML. The client stores it in OPFS (IndexedDB fallback) as a one-chapter "book" with `kind: "article"`, so it opens in the same reader with the same questions, Vault and jump-back, and stays readable offline.

### iPad

- Layout (`layoutFrame` in `src/reader/engine.ts`): one column capped at a 680 px measure and centred; a two-column spread when the window is landscape and the frame fits two 400 px columns plus a 64 px gutter (iPad mini landscape, iPad Air/Pro, desktop). A page turn moves by a whole spread. Split View widths fall back to one column.
- Touch: selection is followed through `selectionchange` (iOS handles), the popover is placed below the selection on coarse pointers (the iOS edit menu sits above), safe-area insets pad the bars and footer.
- Streaming: the server's SSE is checked end to end against a fake upstream on every browser, including iPad WebKit: 36 chunks arrive over ~2.1 s at the upstream's 60 ms pace (no batching), and the answer paints one word per step (`useReveal`, rAF-paced, catching up faster when a backlog builds).

### Notes on a passage

- Save to Vault is a chip. A saved item can carry: the quote, the answer showing when it was saved (`answer.label` names the chip), the follow-up thread (`thread: {q,a}[]`), the reader's comment (`note`, with `#tags`), and handwriting (`ink`).
- Follow-ups use intent `followup`: the same context window, plus the last three Q/A turns (`history`), routed to gemini-3.6-flash. Live: first token 0.84 s, ~2.3k input / ~45 output tokens.
- Handwriting (`shared/ink.ts`, `src/ink/Ink.tsx`): pen pointer events (coalesced, with pressure) start a writing surface over the page from a pen-down near a kept passage; touch is ignored there (palm rejection); mouse can write too on desktop. Each stroke is simplified (1.2 px) and stored as zigzag-delta varints in base64url at half-pixel precision with 16 pressure levels: about 0.5 KB per word. Strokes are relative to the passage's first line, so they follow reflow and are drawn back in the margin (SVG) and as a Vault thumbnail. On Done, a cropped black-on-white PNG goes to `POST /api/ocr` (gemini-3.5-flash-lite, temperature 0, ~1.1k input tokens, ~0.7 s); the text is stored only if the strokes have not changed since, and can be corrected in the Vault.
- Limits of what tests can show: Playwright drives synthetic pen and touch events. Real Apple Pencil hover, the iOS text-selection menu and Scribble are not emulated and need a device check.

### Vault search

MiniSearch (MIT) indexes passage (boost 3), comment (2.5), handwriting text (2.5), tags (3), answer (1.2), follow-ups (1), title (1.5), author (1.2) and chapter (1). Queries are prefix-matched with one typo allowed in words of 5+ letters and two in 9+, words combine with AND, `#tag` tokens filter. The index is built once and patched per edit. Results show the matched words with `<mark>`, open answers that matched, and stream in 30 (search) or 80 (browse) rows at a time as you scroll. Typing uses React's deferred value so keystrokes stay immediate on slower devices.

| Logseq search (Cmd-K) | Vellum Vault |
| --- | --- |
| Full-text over blocks (SQLite FTS5, trigram = substring) | Full text over every field of a note (MiniSearch): word-prefix, not mid-word substring |
| Fuzzy matching (Fuse.js for pages/commands) | Typo tolerance by word length (1–2 edits) |
| Page title search, page refs `[[…]]`, backlinks | Source title/author/chapter search; links back to the exact passage; no page refs or backlinks (graph is later) |
| Tags / properties via queries | `#tags` in comments and handwriting; tag chips; `#tag` in the query |
| Filters: only pages / nodes / current page / files / commands | Filters: source (book or article), type (comments, AI answers, handwriting, books, articles) |
| Recently updated group on empty query | "Recent first" order |
| Keyboard: Cmd-K, ↑↓, Enter, Shift+Enter → sidebar | `/` or ⌘K, ↑↓, Enter jumps to the passage, Esc clears |
| Match highlighting, result count | `<mark>` on matches in quote, comment, answer, follow-ups and handwriting; result count |
| Find in page; search code blocks; create page from search | Not built: find in book text, create from search, saved searches, date ranges |

### Performance (2,000 entries, 15% handwritten)

`e2e/perf.spec.ts` seeds 2,000 entries (1.45 MB; 304 with ink, 143 KB of strokes) and measures in the page. iPad mini WebKit emulation (viewport, UA, touch; not the A15's CPU): Vault open (click to first rows painted) ~250 ms, of which IndexedDB load 25–100 ms and indexing ~65 ms; search itself 0–3 ms; keystroke to results painted 14–48 ms; each keystroke echoes in ~20 ms; all 2,000 rows rendered by scrolling in ~1.3–1.4 s with frames at p95 ≤ 21 ms; opening the book that holds ~1,000 of them ~440 ms to the first page. With Chromium's CPU slowed 4×: Vault open ~0.7 s, keystroke echo median 37 ms, results painted ~75–150 ms.


### Reading settings

- `src/reader/prefs.ts` is the single source of truth: themes (colours in TS so the frame, the chrome and the contrast tests all share them), fonts, spacing, margins and `frameCss(prefs)`.
- **No reload on change.** The frame has a `<style id="vellum-prefs">`; `applyPrefs` swaps its text, so the DOM nodes (and the CSS Custom Highlight ranges on them) survive. A theme change does not reflow at all: the font weight is the same in every theme.
- **Exact position.** Before a reflow, `firstOffsetOnPage` binary-searches for the first character on the page, and this anchor stays put while the reader stays on that page, so a run of size changes never drifts. After `layoutFrame`, the page that holds that character is shown. Reflows run one at a time, and a slider drag collapses into one more pass. Rotation and Split View reuse the same path.
- **Fonts first.** `fontsSettled` waits for the chosen face (bounded at 2.5 s) before measuring, so the anchor never lands on a fallback-font layout.
- **Brightness** is `<Dimmer/>` in the parent document: a fixed black layer, `pointer-events: none`, `z-index` above everything, `will-change: opacity` (its own compositor layer, so a page turn does not repaint it). Opacity is `(1 − brightness) × 0.9`.
- **Measured** (Playwright, no CPU throttle). Reflowing a 16.7k-character window on iPad mini takes 12–31 ms for a size change and 52–68 ms for a font change; a theme change takes about 55 ms with no reflow. Frame gaps during page turns are the same dimmed and undimmed (p95 17 ms).

### Durable store and sync (December 2026)

- **Why.** Browser storage (IndexedDB, OPFS) is a cache: iOS Safari can evict it for a site that has not been used for a while. The server is the source of truth; the browser copy makes everything instant and works offline.
- **Model.** A record is `{kind, id, f}` where `f[field] = [value, t]` (`shared/sync.ts`). Kinds: `book` (metadata, `progress`, `locator`), `highlight` (a Vault entry), `settings`. Merge is per field: larger `t` wins, ties by value text, so every replica converges whatever the arrival order (unit-tested). `null` removes a field; a delete is `deleted: true`. Nothing is hard-deleted by the app; `admin.js purge-book` exists for removing test data and takes a backup first.
- **Why per-field LWW and not CRDT text.** The user is one person on a few devices; the contended fields are small (a comment, a position, a theme). Per-field LWW is simple to reason about and cannot lose a field the other device didn't touch. Two devices editing the *same* comment while offline keep the later one (the earlier text is not merged character by character).
- **Client** (`src/storage/db.ts`, `src/sync/engine.ts`): `putBook/putHighlight/putSettings/deleteHighlight/patchBook` diff the new row against the stored one and write the changed fields to the outbox inside the same IndexedDB transaction. The engine pushes files first (so a book never appears elsewhere without its file), then records in batches (≤ 200 or 1.5 MB), then pulls pages of 500 from its cursor. Incoming fields lose to a newer pending local write for the same field. Writes are stamped `Date.now() + offset`, the offset measured from the server's `serverTime`, so a device with a wrong clock does not win conflicts.
- **Files.** `PUT/GET /api/files/:book/:name`; the server hashes the bytes (SHA-256, optional `x-sha256` check) and stores `books/ab/<sha>` once. `loadBytes` reads the device first and falls back to the server (then keeps the file locally), which also heals a browser that lost only OPFS.
- **Epoch.** Each store has a random epoch (`meta`). A device that sees a different epoch than it last synced with (first run, or a restore from backup, `admin.js new-epoch`) queues everything it holds and resets its cursor.
- **Off by default.** Without `VELLUM_DATA_DIR` the server answers `/api/sync/status` with `enabled:false` and the app behaves exactly as the local-only version (this is how the dev server and most e2e servers run).
- **Backups.** See README. `VACUUM INTO` gives a consistent snapshot while the app writes; the tarball carries the gzipped database and a manifest (counts, database SHA-256, blob SHAs). Book and article files live once in `backups/blobs/`, hard-linked from the live store when possible. `verify` and `restore` check that every blob hashes to its file name.
- **Measured.** See the report in the commit message / README test notes: 2,000 entries (15% handwritten, 1.4 MB) reach a new device in under 2 s on desktop WebKit/Chromium emulation.

## Email to Vellum

Mail from an allowed sender to a private address becomes Vault Inbox cards (`server/mail.ts`, pure rules in `shared/mail.ts`).

- **Receiving.** Two doors, both shut (404) until configured in `/etc/vellum/vellum.env` (root, 0600):
  - `POST /api/mail/agentmail`: an AgentMail webhook (`message.received`), checked with its Svix signature (`VELLUM_AGENTMAIL_WEBHOOK_SECRET`). AgentMail inbox is the private address (`VELLUM_MAIL_ADDRESS`, a random user name, so the address itself is a secret). Optional `VELLUM_AGENTMAIL_API_KEY` lets photo attachments be fetched.
  - `POST /api/mail/in`: any relay (for example a Cloudflare Email Worker): `Authorization: Bearer $VELLUM_MAIL_SECRET`, body raw MIME (`message/rfc822`, envelope sender in `X-Envelope-From`) or JSON.
  - The login gate lets only these two POST paths through without a cookie; each checks its own signature or secret.
- **Checks, in order.** Signature or secret; sender on `VELLUM_MAIL_ALLOW` (exact address or `@domain`; empty list admits nobody); mail is for `VELLUM_MAIL_ADDRESS`; not seen before (`mail_seen`, keyed by event or Message-ID); at most 100 mails an hour. Anything else is dropped with a generic 202. Mail content and secrets are never logged.
- **Cards.** A link and under ~200 characters around it → link card (existing link preview). A long HTML message that reads like a newsletter (list header, 3+ links, or a forward) → an article book (`a-<sha256 of mail:key>`, `article.html` in the file store, synced like any article) plus a link card with `articleId`. Otherwise an idea card: subject, blank line, body. Picture attachments → image cards (inline pictures under 10 KB are skipped). `capturedFrom` is the sender's name or address.
- **Setup.** `VELLUM_MAIL_ADDRESS=… VELLUM_MAIL_ALLOW=a@x,b@y VELLUM_AGENTMAIL_WEBHOOK_SECRET=whsec_… scripts/deploy-contabo.sh --mail` rewrites only the mail lines and restarts. Settings shows the "Email to Vellum" card once the status route reports an address.
