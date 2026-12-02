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

The key stays on the server. Set `VELLUM_GEMINI_API_KEY` (or `GEMINI_API_KEY` as a fallback), in the environment or a gitignored `.env` (see `.env.example`). The model defaults to `gemini-3.8-flash` and can be changed with `VELLUM_GEMINI_MODEL`; `VELLUM_GEMINI_THINKING` sets the thinking level (`MINIMAL` by default, `off` to omit it). `node scripts/check-gemini.mjs` checks the key and model without printing the key. Single-word meanings, example sentences, and a short synonym list come from an offline dictionary and do not call the model. A missing key is reported in the panel; the book still opens.

## Tests

```bash
pnpm test
pnpm test:e2e
```

End-to-end tests run in Chromium, desktop WebKit, and iPhone WebKit. They build public-domain EPUBs (the opening of Pride and Prejudice, plus two other short books) because Project Gutenberg was not reachable from this environment. The Gemini test runs only when a key is present.
