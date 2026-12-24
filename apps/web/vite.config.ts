import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";
import {workbenchCompositionPlugin} from "./workbenchCompositionPlugin.ts";
import {runtimeSdkPlugin, sdkDepsFingerprintPlugin, workbenchSdkSourcePlugin} from "./runtimeSdkPlugin.ts";
import {pdfjsAssetsPlugin} from "./pdfjsAssetsPlugin.ts";

const DEFAULT_PREVIEW_PORT = 5173;
// Vite does not tell a configuration what its command line asked for.
const portRequested = process.argv.slice(2).some(argument => /^(?:--port(?:=|$)|--strictPort$)/u.test(argument));

/** Says so when the preview could not take its usual port and took another.
 * The banner Vite prints next carries the address. */
function portNotice(): Plugin {
  return {name: "workbench-preview-port", configureServer(server) {
    server.httpServer?.once("listening", () => {
      const address = server.httpServer?.address();
      const port = address !== null && typeof address === "object" ? address.port : undefined;
      if (!portRequested && port !== undefined && port !== DEFAULT_PREVIEW_PORT) console.log(`[preview] port ${DEFAULT_PREVIEW_PORT} is in use; using port ${port}`);
    });
  }};
}

export default defineConfig(({command, mode}) => {
  const selection = "none";
  const runtime = command === "build" || mode === "desktop-development" ? "1" : undefined;
  return {
    clearScreen: false,
    define: {
      __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? "0.0.0"),
      __RUNTIME_PLUGINS__: runtime === "1",
    },
    plugins: [react(), tailwindcss(), sdkDepsFingerprintPlugin(), workbenchCompositionPlugin(selection), workbenchSdkSourcePlugin(), runtimeSdkPlugin(runtime, selection), pdfjsAssetsPlugin(), portNotice()],
    resolve: {
      // Runtime plugin bundles import the public React facade from the Core
      // resource protocol. Dedupe the linked workspace copies so that facade
      // components and the Workbench renderer share one hook dispatcher.
      dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
        // Resolve every Core facade and the Workbench source to the exact
        // workspace React instance. Dedupe alone does not cover imports
        // emitted through a protocol-served runtime SDK module.
        "react": path.dirname(createRequire(import.meta.url).resolve("react")),
        "react-dom": path.dirname(createRequire(import.meta.url).resolve("react-dom")),
        // Markdown must decode identical entities in a Worker and in the UI.
        // This package's browser export touches document during module loading;
        // its public default export is the DOM-free WHATWG entity table.
        "decode-named-character-reference": createRequire(import.meta.url).resolve("decode-named-character-reference"),
        "hast-util-from-html-isomorphic": createRequire(import.meta.url).resolve("hast-util-from-html-isomorphic"),
        "node-fetch": fileURLToPath(new URL("./src/shims/citationFetch.ts", import.meta.url)),
        "sync-fetch": fileURLToPath(new URL("./src/shims/citationSyncFetch.ts", import.meta.url)),
      },
    },
    // Pre-bundle the public runtime leaves used by independently built
    // plugins before the first document is loaded. Otherwise the first
    // protocol-served plugin import triggers a Vite dependency re-optimization
    // and reloads the page with a second React dispatcher.
    optimizeDeps: {
      include: [
        "@research-assistant/core/pdf-view", "@research-assistant/core/dictionary", "pdfjs-dist/legacy/build/pdf.mjs",
        "pdfjs-dist/legacy/web/pdf_viewer.mjs", "react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime",
        "react-dom/client",
        // Pre-bundle Markdown/math/code-highlight chat leaves so the first
        // Agent reply never triggers a mid-turn Vite dependency re-optimization
        // reload while a live workspace file delivery event is in flight.
        "react-markdown", "rehype-katex", "katex", "remark-gfm", "remark-math",
        "remark-parse", "remark-rehype", "remark-cjk-friendly", "remark-cjk-friendly-gfm-strikethrough",
        "shiki/core", "shiki/engine/javascript", "shiki/langs/diff.mjs",
        "shiki/themes/github-light.mjs", "shiki/themes/github-dark.mjs",
      ],
    },
    server: {
      port: DEFAULT_PREVIEW_PORT,
      // The usual port is a preference: while another preview holds it, this
      // one takes the next free port and says so. A port asked for on the
      // command line is held strictly, as the desktop launcher holds its own.
      strictPort: portRequested,
    },
  };
});
