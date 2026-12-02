// Copies the self-hosted reading fonts (OFL-1.1, from Fontsource) into public/fonts as
// latin and latin-ext woff2 subsets. Run after `pnpm install` when a font package changes.
import { copyFileSync, mkdirSync, statSync } from "node:fs";

const out = "public/fonts";
mkdirSync(out, { recursive: true });
const sets = [
  ["@fontsource-variable/newsreader", "newsreader", ["latin-wght-normal", "latin-wght-italic", "latin-ext-wght-normal", "latin-ext-wght-italic"]],
  ["@fontsource-variable/literata", "literata", ["latin-wght-normal", "latin-wght-italic", "latin-ext-wght-normal", "latin-ext-wght-italic"]],
  ["@fontsource-variable/atkinson-hyperlegible-next", "atkinson-hyperlegible-next", ["latin-wght-normal", "latin-wght-italic", "latin-ext-wght-normal", "latin-ext-wght-italic"]],
  ["@fontsource/opendyslexic", "opendyslexic", ["latin-400-normal", "latin-400-italic", "latin-700-normal"]],
];
let total = 0;
for (const [pkg, name, files] of sets) {
  for (const file of files) {
    const from = `node_modules/${pkg}/files/${name}-${file}.woff2`;
    const to = `${out}/${name}-${file}.woff2`;
    copyFileSync(from, to);
    total += statSync(to).size;
    console.log(`${to} ${(statSync(to).size / 1024).toFixed(1)} KB`);
  }
}
console.log(`total ${(total / 1024).toFixed(0)} KB`);
