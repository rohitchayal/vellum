import { DEMO, demoRoot } from "../demo/demo";
import { MARGIN_TEXT, type MarginText } from "../../shared/margins";
import { GRAIN_NIGHT, GRAIN_PAPER, GRAIN_SIZE } from "./grain";

/**
 * Reading appearance: themes, fonts, size, spacing, margins, justification.
 * One source of truth for the reading frame (iframe CSS) and the app chrome (CSS variables).
 */

export type ThemeName = "light" | "sepia" | "grey" | "dark" | "black" | "dusk" | "ink" | "moon";
export type FontId = "newsreader" | "literata" | "atkinson" | "dyslexic";
export type Spacing = "compact" | "normal" | "relaxed" | "loose";
export type Margins = "narrow" | "normal" | "wide";

/** What is stored (per device, IndexedDB `kv/settings`). Older records only have theme/fontSize/view. */
export type ReadingSettings = {
  theme: ThemeName;
  fontSize: number;
  view: "grid" | "list" | "piles" | "covers";
  font?: FontId;
  spacing?: Spacing;
  margins?: Margins;
  justify?: boolean;
  hyphens?: boolean;
  /** Follow the system light/dark setting, using the last day and night themes picked. */
  auto?: boolean;
  dayTheme?: ThemeName;
  nightTheme?: ThemeName;
  /** A faint paper grain on the page and the reader bars. Off by default. */
  grain?: boolean;
};

/** Everything the reading frame needs, fully resolved. */
export type ReadingPrefs = { theme: ThemeName; fontSize: number; font: FontId; spacing: Spacing; margins: Margins; justify: boolean; hyphens: boolean; margin?: boolean; grain?: boolean };

/**
 * Margin mode keeps one layout (so handwriting stays where it was written): the book serif at the margin size,
 * normal spacing, ragged right, hyphenation on. The theme is still yours.
 */
export function marginPrefs(base: ReadingPrefs, text: MarginText = MARGIN_TEXT): ReadingPrefs {
  // fontSize is in margin units here (see frameCss); spacing is the book's own margin-mode spacing.
  return { ...base, fontSize: text.size, font: "newsreader", spacing: text.spacing, margins: "normal", justify: false, hyphens: true, margin: true };
}

export const SIZE_MIN = 12;
export const SIZE_MAX = 44;
export const SIZE_DEFAULT = 20;

export type Theme = {
  id: ThemeName;
  label: string;
  night: boolean;
  /** A dimmed light page (dark ink on grey paper): not a dark scheme, but images are toned down and it counts as a night pick. */
  dim?: boolean;
  /** Reading page and app chrome. */
  paper: string;
  read: string;
  muted: string;
  /** #tags and other gold accents: at least 4.5:1 on every surface of the theme. */
  tag: string;
  panel: string;
  bg: string;
  card: string;
  line: string;
  /** Kept passages and the jump-back flash, drawn under the text. */
  hl: string;
  flash: string;
  /** Handwriting. */
  ink: string;
  shadow: string;
};

export const THEMES: Record<ThemeName, Theme> = {
  light: { id: "light", label: "Light", night: false, paper: "#ffffff", read: "#1c1a18", muted: "#57514a", tag: "#176f62", panel: "#f6f4f1", bg: "#f4f1ed", card: "#ffffff", line: "rgba(28,26,24,.13)", hl: "rgba(255,206,30,.40)", flash: "rgba(236,150,20,.5)", ink: "#27466e", shadow: "rgba(20,16,12,.14)" },
  sepia: { id: "sepia", label: "Paper", night: false, paper: "#f5ecd9", read: "#3a2b1d", muted: "#5c4a36", tag: "#176f62", panel: "#ede1c8", bg: "#efe4cf", card: "#faf4e6", line: "rgba(58,43,29,.16)", hl: "rgba(238,172,28,.36)", flash: "rgba(200,120,20,.48)", ink: "#2b4566", shadow: "rgba(58,43,29,.16)" },
  grey: { id: "grey", label: "Dim", night: true, paper: "#44413d", read: "#eee9e1", muted: "#ddd7cd", tag: "#a5edda", panel: "#4c4945", bg: "#403d39", card: "#4a4743", line: "rgba(238,233,225,.18)", hl: "rgba(232,172,52,.3)", flash: "rgba(240,175,60,.42)", ink: "#b9d3f2", shadow: "rgba(0,0,0,.3)" },
  dark: { id: "dark", label: "Dark", night: true, paper: "#1b1a19", read: "#e3ddd2", muted: "#b8b0a4", tag: "#70cfb9", panel: "#262523", bg: "#1b1a19", card: "#242321", line: "rgba(227,221,210,.15)", hl: "rgba(246,190,64,.30)", flash: "rgba(236,170,60,.42)", ink: "#9fc0ea", shadow: "rgba(0,0,0,.45)" },
  black: { id: "black", label: "Black", night: true, paper: "#000000", read: "#d2cdc5", muted: "#aaa399", tag: "#70cfb9", panel: "#141414", bg: "#000000", card: "#111111", line: "rgba(210,205,197,.16)", hl: "rgba(240,184,60,.30)", flash: "rgba(226,160,50,.42)", ink: "#8fb3e0", shadow: "rgba(0,0,0,.6)" },
  dusk: { id: "dusk", label: "Dusk", night: false, dim: true, paper: "#b2afa7", read: "#26231f", muted: "#3d3933", tag: "#125b50", panel: "#bbb8b0", bg: "#a6a39b", card: "#c0bdb5", line: "rgba(38,35,31,.2)", hl: "rgba(214,160,40,.38)", flash: "rgba(176,108,16,.5)", ink: "#22406a", shadow: "rgba(30,26,20,.22)" },
  ink: { id: "ink", label: "Ink", night: true, paper: "#1d1d1b", read: "#aeada6", muted: "#93928c", tag: "#79c9b5", panel: "#272725", bg: "#171716", card: "#232321", line: "rgba(174,173,166,.16)", hl: "rgba(196,150,60,.26)", flash: "rgba(205,150,55,.36)", ink: "#98b4d6", shadow: "rgba(0,0,0,.5)" },
  moon: { id: "moon", label: "Moon", night: true, paper: "#22262b", read: "#cfcac1", muted: "#a5a199", tag: "#70cfb9", panel: "#2b3036", bg: "#1c1f23", card: "#282c32", line: "rgba(207,202,193,.15)", hl: "rgba(210,165,70,.30)", flash: "rgba(214,160,60,.38)", ink: "#9cbbe0", shadow: "rgba(0,0,0,.45)" },
};
export const THEME_ORDER: ThemeName[] = ["light", "sepia", "dusk", "grey", "dark", "ink", "moon", "black"];

export type FontSpec = { id: FontId; label: string; family: string; stack: string; note: string; files: { file: string; weight: string; style: string; range: "latin" | "latin-ext" }[]; scale: number };

const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT = "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";

const variable = (name: string) => [
  { file: `${name}-latin-wght-normal`, weight: "200 800", style: "normal", range: "latin" as const },
  { file: `${name}-latin-wght-italic`, weight: "200 800", style: "italic", range: "latin" as const },
  { file: `${name}-latin-ext-wght-normal`, weight: "200 800", style: "normal", range: "latin-ext" as const },
  { file: `${name}-latin-ext-wght-italic`, weight: "200 800", style: "italic", range: "latin-ext" as const },
];

export const FONTS: Record<FontId, FontSpec> = {
  newsreader: { id: "newsreader", label: "Newsreader", family: "VR Newsreader", stack: `"VR Newsreader", Georgia, serif`, note: "Book serif", files: variable("newsreader"), scale: 1 },
  literata: { id: "literata", label: "Literata", family: "VR Literata", stack: `"VR Literata", Georgia, serif`, note: "Screen serif", files: variable("literata"), scale: 0.94 },
  atkinson: { id: "atkinson", label: "Atkinson", family: "VR Atkinson", stack: `"VR Atkinson", system-ui, sans-serif`, note: "Hyperlegible sans", files: variable("atkinson-hyperlegible-next"), scale: 0.95 },
  dyslexic: {
    id: "dyslexic", label: "OpenDyslexic", family: "VR OpenDyslexic", stack: `"VR OpenDyslexic", "VR Atkinson", sans-serif`, note: "Dyslexia-friendly", scale: 0.86,
    files: [
      { file: "opendyslexic-latin-400-normal", weight: "400", style: "normal", range: "latin" },
      { file: "opendyslexic-latin-400-italic", weight: "400", style: "italic", range: "latin" },
      { file: "opendyslexic-latin-700-normal", weight: "700", style: "normal", range: "latin" },
    ],
  },
};
export const FONT_ORDER: FontId[] = ["newsreader", "literata", "atkinson", "dyslexic"];

export const SPACING: Record<Spacing, { label: string; lineHeight: number; paragraph: number }> = {
  compact: { label: "Compact", lineHeight: 1.35, paragraph: 0.7 },
  normal: { label: "Normal", lineHeight: 1.55, paragraph: 0.9 },
  relaxed: { label: "Relaxed", lineHeight: 1.75, paragraph: 1 },
  loose: { label: "Loose", lineHeight: 1.95, paragraph: 1.1 },
};
export const SPACING_ORDER: Spacing[] = ["compact", "normal", "relaxed", "loose"];

/** `measure` caps a single column (px); `side` is the page's inner side margin (px). */
export const MARGINS: Record<Margins, { label: string; measure: number; side: number }> = {
  narrow: { label: "Narrow", measure: 820, side: 0 },
  normal: { label: "Normal", measure: 680, side: 4 },
  wide: { label: "Wide", measure: 560, side: 26 },
};
export const MARGIN_ORDER: Margins[] = ["narrow", "normal", "wide"];

export function clampSize(size: number): number {
  return Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(Number(size) || SIZE_DEFAULT)));
}

function isTheme(value: unknown): value is ThemeName {
  return typeof value === "string" && value in THEMES;
}

/** The theme on screen now. */
export function resolveTheme(settings: Pick<ReadingSettings, "theme" | "auto" | "dayTheme" | "nightTheme">, systemDark: boolean): ThemeName {
  const picked = isTheme(settings.theme) ? settings.theme : "light";
  if (!settings.auto) return picked;
  if (systemDark) return isTheme(settings.nightTheme) ? settings.nightTheme : THEMES[picked].night ? picked : "dark";
  return isTheme(settings.dayTheme) ? settings.dayTheme : THEMES[picked].night ? "light" : picked;
}

export function readingPrefs(settings: ReadingSettings, systemDark = false): ReadingPrefs {
  return {
    theme: resolveTheme(settings, systemDark),
    fontSize: clampSize(settings.fontSize),
    font: settings.font && settings.font in FONTS ? settings.font : "newsreader",
    spacing: settings.spacing && settings.spacing in SPACING ? settings.spacing : "normal",
    margins: settings.margins && settings.margins in MARGINS ? settings.margins : "normal",
    justify: Boolean(settings.justify),
    hyphens: settings.hyphens ?? true,
    grain: Boolean(settings.grain),
  };
}

/** Picking a theme by hand; with Auto on, it becomes the day or night choice. */
export function pickTheme(settings: ReadingSettings, theme: ThemeName): ReadingSettings {
  const next = { ...settings, theme };
  if (settings.auto) {
    if (THEMES[theme].night || THEMES[theme].dim) next.nightTheme = theme;
    else next.dayTheme = theme;
  }
  return next;
}

/** Does going from a to b change where lines break? (Theme alone does not.) */
export function reflows(a: ReadingPrefs, b: ReadingPrefs): boolean {
  return a.fontSize !== b.fontSize || a.font !== b.font || a.spacing !== b.spacing || a.margins !== b.margins || a.justify !== b.justify || a.hyphens !== b.hyphens || Boolean(a.margin) !== Boolean(b.margin);
}

export function fontFaces(base = (DEMO ? demoRoot : "/") + "fonts"): string {
  return Object.values(FONTS).flatMap((font) => font.files.map((face) =>
    `@font-face{font-family:"${font.family}";src:url(${base}/${face.file}.woff2) format("woff2");font-weight:${face.weight};font-style:${face.style};font-display:swap;unicode-range:${face.range === "latin" ? LATIN : LATIN_EXT};}`,
  )).join("\n");
}

/** CSS for the reading frame. Replaced in place when a setting changes (no reload). */
export function frameCss(prefs: ReadingPrefs): string {
  const theme = THEMES[prefs.theme];
  const font = FONTS[prefs.font];
  const spacing = SPACING[prefs.spacing];
  const margins = MARGINS[prefs.margins];
  const size = Math.round(prefs.fontSize * font.scale * 10) / 10;
  // Margin mode: the size is in margin units; the layout sets --mu (px per unit) for this screen.
  const fontSize = prefs.margin ? `calc(var(--mu, 1) * ${prefs.fontSize}px)` : `${size}px`;
  return `
    html,body{background:${theme.paper};color:${theme.read};color-scheme:${theme.night ? "dark" : "light"};box-sizing:border-box;overflow-x:clip;}${prefs.grain ? `
    /* Grain sits on the still page behind the sliding text, so a page turn never repaints it. */
    html{background-image:url(${theme.night ? GRAIN_NIGHT : GRAIN_PAPER});background-size:${GRAIN_SIZE}px ${GRAIN_SIZE}px;}body{background:transparent;}` : ""}
    *,*::before,*::after{box-sizing:inherit;}
    #flow{font-family:${font.stack};font-size:${fontSize};line-height:${spacing.lineHeight};padding-left:${margins.side}px;padding-right:${margins.side}px;
      text-align:${prefs.justify ? "justify" : "start"};hyphens:${prefs.hyphens ? "auto" : "manual"};-webkit-hyphens:${prefs.hyphens ? "auto" : "manual"};
      font-weight:${prefs.font === "dyslexic" ? 400 : 450};overflow-wrap:anywhere;max-width:100%;}
    p,blockquote,figure{margin-bottom:${spacing.paragraph}em;}
    ::highlight(vellum){background:${theme.hl};color:inherit;}
    ::highlight(vellum-flash){background:${theme.flash};color:inherit;}
    ::highlight(vellum-question){text-decoration:underline dotted;text-decoration-color:${theme.night || theme.dim ? "rgba(227,221,210,.7)" : "rgba(40,34,28,.55)"};text-decoration-thickness:1.5px;text-underline-offset:4px;}
    /* The live selection (a word looked up, a passage being asked about) is a passing system-blue tint, never the
       kept colour: yellow means saved to the Vault, and the tint goes when the popup closes. */
    ::highlight(vellum-sel){background:${theme.night ? "rgba(10,132,255,.34)" : "rgba(0,122,255,.2)"};color:inherit;}
    img,svg,video,iframe{max-width:100%;height:auto;${theme.night || theme.dim ? "filter:brightness(.88);" : ""}}
  `;
}

/** CSS variables for the app chrome (library, reader bars, popover, panels, Vault). */
export function chromeVars(name: ThemeName): Record<string, string> {
  const t = THEMES[name];
  return {
    "--grain": `url(${t.night ? GRAIN_NIGHT : GRAIN_PAPER})`,
    "--bg": t.bg, "--fg": t.read, "--muted": t.muted, "--tag": t.tag, "--line": t.line, "--card": t.card,
    "--suggested-tag": t.night ? "#b5c8df" : t.dim ? "#2f455e" : "#526a83",
    "--suggested-bg": t.night ? "color-mix(in srgb, #8296ad 13%, " + t.card + ")" : t.dim ? "#c7cdd0" : "#edf2f7",
    "--suggested-border": t.night ? "#8296ad" : "#8296ad",
    "--paper": t.paper, "--read": t.read, "--panel": t.panel, "--hl": t.hl, "--pen": t.ink, "--shadow": t.shadow, "--flash": t.flash,
  };
}
