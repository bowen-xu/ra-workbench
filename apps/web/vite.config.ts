import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";
import {workbenchCompositionPlugin} from "./workbenchCompositionPlugin.ts";
import {runtimeSdkPlugin, workbenchSdkSourcePlugin} from "./runtimeSdkPlugin.ts";


export default defineConfig(({command, mode}) => {
  const selection = "none";
  const runtime = command === "build" || mode === "desktop-development" ? "1" : undefined;
  return {
    clearScreen: false,
    define: {
      __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? "0.0.0"),
      __RUNTIME_PLUGINS__: runtime === "1",
    },
    plugins: [react(), workbenchCompositionPlugin(selection), workbenchSdkSourcePlugin(), runtimeSdkPlugin(runtime, selection)],
    resolve: {
      // Runtime plugin bundles import the public React facade from the Core
      // resource protocol. Dedupe the linked workspace copies so that facade
      // components and the Workbench renderer share one hook dispatcher.
      dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
      alias: {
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
        "@research-assistant/core/collections", "@research-assistant/core/knowledge", "@research-assistant/core/literature",
        "@research-assistant/core/synthesis", "@research-assistant/core/pdf-view", "pdfjs-dist/legacy/build/pdf.mjs",
        "pdfjs-dist/legacy/web/pdf_viewer.mjs", "react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime",
        "react-dom/client",
      ],
    },
    server: {
      port: 5173,
      strictPort: true,
    },
  };
});
