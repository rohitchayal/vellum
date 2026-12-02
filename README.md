# Vellum

A local EPUB reader with a reading companion. Books stay in the browser. The page turns without waiting on a network. A companion can talk about the sentence in front of you.

The screens in `mockup/` are the earlier stills. The app itself is the Vite client and the small Node server.

## Run

```bash
pnpm install
pnpm dev
```

Open http://127.0.0.1:4731. Drop an EPUB, or use Add.

`pnpm dev` starts the API on port 4732 and the web app on 4731. The web app proxies `/api` to the API.

## Production

```bash
pnpm build
pnpm start
```

`pnpm start` serves the built client and the companion API on port 4731 (`PORT` overrides it).

```bash
docker build -t vellum .
docker run -p 4731:4731 -e VELLUM_GEMINI_API_KEY=... vellum
```

## Companion

The key stays on the server. Set `VELLUM_GEMINI_API_KEY` (or `GEMINI_API_KEY` as a fallback), in the environment or a gitignored `.env` (see `.env.example`). The model defaults to `gemini-3.8-flash` and can be changed with `VELLUM_GEMINI_MODEL`; `VELLUM_GEMINI_THINKING` sets thinking: a level (`LOW` by default; gemini-3.8-flash rejects `MINIMAL`), a number for a token budget (`0`), or `off` to omit it. If the model rejects the setting, the server retries once without it and logs a warning. Chips are routed per model for speed (`VELLUM_GEMINI_MODELS`, default `meaning/explain/example=gemini-3.5-flash-lite:MINIMAL, author-intent/learn=gemini-3.6-flash:MINIMAL`; set it to `none` to send everything to `VELLUM_GEMINI_MODEL`). `VELLUM_RATE_LIMIT` (default 30 requests/min per IP) and `VELLUM_ANSWER_CACHE=0` (turns off the in-memory answer cache) exist for live measurement runs. `node scripts/check-gemini.mjs` checks the key and model without printing the key. `scripts/live-run.sh r1` starts a keyed server and runs the opt-in live Playwright suite (`VELLUM_LIVE=1`) on all three browsers, writing per-tap usage to `../live-results/` and phone shots to `../shots/live_phone_*.png`. Single-word meanings, example sentences, and a short synonym list come from an offline dictionary and do not call the model. A missing key is reported in the panel; the book still opens.

## iPad, notes and handwriting

- **iPad.** Tested on iPad mini (744×1133 portrait, 1133×744 landscape) in WebKit with an iPadOS (desktop-class) user agent and touch. Portrait keeps a ~680 px reading measure; landscape (and desktop) shows a two-page spread when each column gets at least 400 px. Split View / Slide Over widths (320–694 px) fall back to one column with no sideways scroll. Safe-area insets pad the bars; touch targets grow on coarse pointers; the selection popover goes below the selection on touch.
- **Save to Vault** is one of the selection chips. Saving keeps the highlight, the answer that is showing (labelled by its chip), any follow-ups, and an optional comment typed straight after (Enter saves, Shift+Enter breaks a line; `#tags` work). Comments stay editable in the Vault.
- **Follow-ups.** Under each answer, a small field takes a clarifying question ("simpler?"). It sends the same passage context plus up to three earlier Q/A turns, streams inline on gemini-3.6-flash, and the thread is saved with the highlight.
- **Apple Pencil.** On or just beside a kept passage, the Pencil (`pointerType: "pen"`) opens a writing surface; fingers never draw (palm rejection) and still scroll, select and turn pages. Strokes are stored as compact vectors (≈0.5 KB per word) anchored to the passage, drawn back in the margin and in the Vault, and read once with Gemini flash-lite (`POST /api/ocr`, a cropped PNG) so the words are searchable; the recognised text can be corrected in the Vault.
- **Vault search** (MiniSearch, MIT): prefix and typo-tolerant full text over passage, comment, answer, follow-ups, handwriting text, tags, title, author and chapter; `#tag` filters, source and type filters, highlighted matches, recent-first order, keyboard (`/` or ⌘K, ↑↓, Enter, Esc).

## Reading settings (Aa)

The **Aa** button opens *Text and display*: a card at the top right on iPad and desktop, a bottom sheet on phones (drag the handle or header down, tap outside, or press Esc to close). Every change applies at once and is saved: reading settings in IndexedDB, brightness and warmth per device in `localStorage`.

- **Brightness.** The slider dims the page below what the device can do at its lowest backlight setting, the same way Kindle does it: a black layer over everything (reader, bars, popovers, the panel itself) that reaches 90% black at 0. 100% means no dimming. A web page cannot make the screen *brighter* than the system setting; it can only darken. **Warm** adds an amber multiply tint (night-light style). The layer takes no pointer events, so taps, selection, the Pencil and page turns go straight through.
- **Themes.** Light (white), Paper (sepia), Dim (warm grey, half dark), Dark and Black (true #000 for OLED), plus *Match system* with separate day and night choices. Page, highlights, popover, panel, Library, Vault and bars all follow the theme, and every text pair passes WCAG AA (4.5:1 or better; checked in unit and e2e tests).
- **Text.** Size 12–44 px (a slider plus A−/A+ steps), four self-hosted fonts (Newsreader, Literata, Atkinson Hyperlegible Next, OpenDyslexic; latin + latin-ext woff2 subsets, SIL OFL 1.1, via Fontsource), four line spacings, three margins, justify and hyphenation toggles, and Reset.
- **Keeps your place.** Changing type reflows the current page in place (no reload) and returns to the page showing the same first character. Highlights, notes, ink and Vault jump links keep working.
- **Page turns.** Tap the left or right edge, swipe sideways (touch) or use the arrow keys.

## Tests

```bash
pnpm test
pnpm test:e2e
```

End-to-end tests run in Chromium, desktop WebKit, iPhone WebKit, and iPad mini WebKit (portrait and landscape). A fake Gemini upstream (`e2e/fake-gemini.mjs`, one word per 60 ms) behind a second app server (`VELLUM_GEMINI_ORIGIN`, fake key, port 4733) checks that answers stream word by word end to end on every browser. `VELLUM_PERF=1 pnpm exec playwright test e2e/perf.spec.ts` seeds a 2,000-entry Vault and writes timings to `../perf-results/` (`VELLUM_PERF_THROTTLE=4` slows Chromium's CPU). They build public-domain EPUBs (the opening of Pride and Prejudice, plus two other short books) because Project Gutenberg was not reachable from this environment. The Gemini test runs only when a key is present.
