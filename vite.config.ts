import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";

/** pdf.js's fonts, CMaps, ICC profiles and image decoders, served from /pdfjs/ and fetched only when a PDF needs them. */
const PDFJS_DIRS = ["cmaps", "standard_fonts", "wasm", "iccs"];
function pdfjsAssets(): Plugin {
  const root = join(process.cwd(), "node_modules", "pdfjs-dist");
  return {
    name: "vellum-pdfjs-assets",
    configureServer(server) {
      server.middlewares.use("/pdfjs", (req, res, next) => {
        const path = normalize(decodeURIComponent((req.url || "").split("?")[0])).replace(/^([/\\])+/, "");
        const file = join(root, path);
        if (!file.startsWith(root) || !PDFJS_DIRS.includes(path.split(/[/\\]/)[0]) || !existsSync(file)) return next();
        res.end(readFileSync(file));
      });
    },
    closeBundle() {
      for (const dir of PDFJS_DIRS) cpSync(join(root, dir), join(process.cwd(), process.env.VITE_DEMO === "1" ? "dist-demo" : "dist", "pdfjs", dir), { recursive: true });
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsAssets()],
  server: {
    port: 4731,
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:4732" },
  },
  build: {
    target: "es2022",
    sourcemap: false,
  },
});
