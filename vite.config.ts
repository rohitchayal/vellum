import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import { nextBuildVersion, readBuildVersion, stampServiceWorker } from "./scripts/build-version";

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

/** Every production and demo build gets one automatic version for its app, service worker and server. */
function releaseVersion(): Plugin {
  let version = 67;
  let outDir = "";
  let source = "";
  let building = false;
  return {
    name: "vellum-release-version",
    config(_config, env) {
      building = env.command === "build";
      if (!building) {
        version = 67;
        return { define: { __VELLUM_BUILD_VERSION__: JSON.stringify(version) } };
      }
      const root = process.cwd();
      const out = resolve(root, _config.build?.outDir || "dist");
      version = nextBuildVersion(Date.now(), readBuildVersion(out) || 67);
      return { define: { __VELLUM_BUILD_VERSION__: JSON.stringify(version) } };
    },
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      source = join(config.publicDir || join(config.root, "public"), "sw.js");
    },
    closeBundle() {
      if (!building) return;
      const sw = stampServiceWorker(readFileSync(source, "utf8"), version);
      writeFileSync(join(outDir, "sw.js"), sw);
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsAssets(), releaseVersion()],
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
