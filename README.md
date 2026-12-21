# Vellum

**Self-hosted Kindle + Readwise + second brain in one fast web app.**

Read EPUBs, PDFs and web articles. Look up words instantly with an offline dictionary. Keep highlights and notes in a Vault, organise them with `#hashtags`, and export any tag page as one Markdown file for your AI assistant. Your library syncs between iPhone, iPad and laptop, and it all runs on your own server.

**[Try the live demo →](https://rohitchayal.github.io/vellum/)**

The demo runs entirely in your browser: no sign-in, no server, no API key. It opens with *Pride and Prejudice* and a few sample notes.

<p>
  <img src="docs/screenshots/iphone-reader-dictionary.png" width="23%" alt="iPhone reader with the offline dictionary" />
  <img src="docs/screenshots/ipad-margin-ink.png" width="32%" alt="iPad Margin Mode with a handwritten note" />
  <img src="docs/screenshots/iphone-ideas-page.png" width="23%" alt="The #ideas tag page" />
  <img src="docs/screenshots/ipad-slim-rail.png" width="32%" alt="iPad library with the slim rail" />
</p>

## Features

- **Read anything.** EPUB, PDF and web articles, with page turns that never wait on the network. Books are stored on the device and work offline.
- **Offline WordNet dictionary.** Select a word and **Meaning** and **Synonyms** answer instantly from a built-in dictionary, even with no connection.
- **AI companion (optional).** Explain, give an example, learn more, ask who someone is, or ask your own question, using your own Gemini API key. Questions you save are answered in the background and wait in the **Question Queue**.
- **Margin Mode.** On iPad, write in the margins with Apple Pencil. When you leave Margin Mode, the ink is turned into real Vault highlights and `#hashtags`.
- **Vault and `#hashtag` pages.** Highlights, comments and notes collect in the Vault. Every `#hashtag` is a page where you can write, link notes and arrange ideas.
- **Single-page Markdown export.** Export the Vault, or one `#hashtag` page, as one Markdown file that is easy to hand to an AI agent.
- **Sync across devices.** iPhone, iPad and laptop share one library through your server.
- **Share Sheet and email capture.** Send links, text, photos and EPUBs from the iOS Share Sheet, or forward email to your own inbox.

## Quick start

```bash
cp .env.example .env      # set VELLUM_PASSWORD
docker compose up -d     # open http://localhost:3000
```

`VELLUM_PASSWORD` is the only required setting. A Gemini API key (`GEMINI_API_KEY`) is optional and only needed for live AI answers; everything else works without it. Your data lives in `./data`.

Without Docker:

```bash
pnpm install && pnpm build
VELLUM_PASSWORD=choose-a-password VELLUM_DATA_DIR=./data pnpm start   # port 4731
```

For development, `pnpm dev` starts the web app on http://127.0.0.1:4731 and the API on port 4732.

## Live demo (static, GitHub Pages)

```bash
pnpm build:demo
python3 -m http.server 8080 --directory dist-demo
```

The demo build (`VITE_DEMO=1`, relative paths) is a static site. It keeps everything in the visitor's browser in its own database, makes no server calls, and works from a sub-folder such as `https://<user>.github.io/<repo>/`. The included `.github/workflows/demo-pages.yml` publishes `dist-demo` to GitHub Pages (turn on **Settings → Pages → Source: GitHub Actions**). Add `?demo=1` to a normal build to try demo mode too.

## iOS Share Sheet Shortcut

1. In Vellum, open **Settings → Share Sheet Shortcut** and create a key for your phone. Copy the endpoint URL and the `Authorization` header value.
2. Open **Shortcuts**, tap **+**, and name it *Send to Vellum*.
3. Tap **ⓘ** and switch on **Show in Share Sheet**. Under **Receive**, keep URLs, Text, Safari web pages and Images, and also switch on **Files** and **PDFs** so books can come in.
4. Add an **If** action: *if Shortcut Input has any Safari web pages*. Inside it, add **Run JavaScript on Web Page** with `completion(document.documentElement.outerHTML);`.
5. After the If, add **Get Contents of URL** with your endpoint. Tap **Show More**, set **Method** to **POST**, and add the header **Authorization** with the value from step 1.
6. Set **Request Body** to **Form**, then add these fields:
   - **Text** field `url` = *Shortcut Input*
   - **Text** field `html` = *JavaScript result*
   - **File** field `file` = *Shortcut Input* (needed for EPUBs and photos; keep the two text fields as Text)
7. Add **Get Dictionary Value** (*message* in *Contents of URL*), then **Show Notification** with that value.
8. Share from Safari, Photos or Files › **Send to Vellum**. To send a book, share the EPUB from the **Files** app.

## Configuration

See [`.env.example`](.env.example). Only `VELLUM_PASSWORD` is required. Gemini and AgentMail (email capture) settings are optional. More design notes are in [`ARCHITECTURE.md`](ARCHITECTURE.md).

## License

[MIT](LICENSE) © 2026 Rohit Chayal. The demo book, *Pride and Prejudice* by Jane Austen, is from [Project Gutenberg](https://www.gutenberg.org/ebooks/1342) and is in the public domain in the USA.
