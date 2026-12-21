import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {createRequire, stripTypeScriptTypes} from "node:module";
import {withCachedBuild} from "./build-artifacts.mts";
import {prepareNoteQuery} from "./prepare-note-query.mts";
import {linkPreviewHostDependencies, resolveHostPackageDependencies} from "./preview-host-dependencies.mts";
import {emitPreviewModules, packPreview} from "../preview-host/plugin-preview.mts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "apps/web/package.json"));
const receipt = await withCachedBuild({root, kind: "preview-host", exclude: ["apps/web/public/dictionary"], inputs: [
  "apps/web", "packages/ui", "packages/workbench-capabilities", "preview-host", "tests/setup", "apps/desktop/agent-resources", "scripts/build-preview-host.mts", "scripts/preview-host-dependencies.mts", "scripts/prepare-note-query.mts",
  "patches", "tsconfig.preview-host.json", "tsconfig.base.json", "package.json", "pnpm-lock.yaml",
]}, async ({workDirectory, logDirectory, output}) => {
  prepareNoteQuery();
  const {build: viteBuild, loadConfigFromFile} = await import(pathToFileURL(require.resolve("vite")).href);
  const {default: tailwindcss} = await import(pathToFileURL(require.resolve("@tailwindcss/vite")).href);
  const config = await loadConfigFromFile({command: "build", mode: "production"},
    path.join(root, "apps/web/vite.config.ts"), path.join(root, "apps/web"));
  const sdk = config?.config.plugins.flat(Infinity).find((plugin: unknown) => plugin !== null && typeof plugin === "object" && "name" in plugin && plugin.name === "workbench-runtime-sdk") as {api?: {facades: readonly {source: string; name: string}[]}} | undefined;
  if (!sdk?.api?.facades) throw new Error("preview_host_sdk_surface_missing");
  const surface = JSON.parse(await fs.readFile(path.join(root, "apps/web/previewHostSurface.json"), "utf8")) as {
    modules: readonly {readonly name: string; readonly source: string}[]; styles: readonly {readonly name: string; readonly source: string}[];};
  await emitPreviewModules({root, config: path.join(root, "tsconfig.preview-host.json"),
    sourceRoots: ["apps/web/src", "apps/desktop/agent-resources"],
    entryFiles: [...sdk.api.facades.filter(facade => facade.source.startsWith("apps/")).map(facade => path.join(root, facade.source)),
      ...surface.modules.map(module => path.join(root, module.source)),
      ...["tests/setup/browserNotesDatabase.ts", "apps/web/src/core/features/agent/markdown/markdownWorker.testSetup.ts"].map(file => path.join(root, file)),
      ...["citationFetch.ts", "citationSyncFetch.ts"].map(file => path.join(root, "apps/web/src/shims", file))],
    output: path.join(output, "modules"), workDirectory, logDirectory});
  // Plugin previews do not run @tailwindcss/vite, so pre-compile the workbench
  // Tailwind stylesheet (layers + utilities + Rhea/Olive tokens) and import it
  // at the top of the emitted global styles.css. Restore NODE_ENV afterwards
  // because Vite sets NODE_ENV=production during build, which would otherwise
  // alter withCachedBuild's post-build environment fingerprint check.
  const previousNodeEnv = process.env.NODE_ENV;
  let tailwindResult: Awaited<ReturnType<typeof viteBuild>>;
  try {
    tailwindResult = await viteBuild({
      configFile: false,
      logLevel: "silent",
      root: path.join(root, "apps/web"),
      publicDir: false,
      cacheDir: path.join(workDirectory, "vite-tailwind-cache"),
      plugins: [tailwindcss()],
      build: {
        outDir: path.join(workDirectory, "vite-tailwind-out"),
        emptyOutDir: false,
        write: false,
        cssMinify: false,
        rollupOptions: {
          input: path.join(root, "apps/web/src/core/styles/tailwind.css"),
        },
      },
    });
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
  const tailwindOutputs = Array.isArray(tailwindResult)
    ? tailwindResult.flatMap((entry: {readonly output: readonly {readonly fileName: string; readonly type: string; readonly source?: string | Uint8Array}[]}) => entry.output)
    : (tailwindResult as {readonly output: readonly {readonly fileName: string; readonly type: string; readonly source?: string | Uint8Array}[]}).output;
  const compiledTailwindCss = tailwindOutputs.find(asset => asset.type === "asset" && asset.fileName.endsWith(".css"))?.source;
  if (typeof compiledTailwindCss !== "string" || compiledTailwindCss.length === 0) {
    throw new Error("preview_host_tailwind_css_missing");
  }
  const emittedCoreStylesDir = path.join(output, "modules/apps/web/src/core/styles");
  await fs.mkdir(emittedCoreStylesDir, {recursive: true});
  await fs.writeFile(path.join(emittedCoreStylesDir, "tailwind.compiled.css"), compiledTailwindCss, "utf8");
  const emittedGlobalStylesPath = path.join(output, "modules/apps/web/src/core/styles.css");
  const emittedGlobalStyles = await fs.readFile(emittedGlobalStylesPath, "utf8");
  await fs.writeFile(emittedGlobalStylesPath, `@import "./styles/tailwind.compiled.css";\n${emittedGlobalStyles}`, "utf8");
  const metadata = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  const frontend = JSON.parse(await fs.readFile(path.join(root, "apps/web/package.json"), "utf8"));
  const exports: Record<string, unknown> = {".": {types: "./modules/preview-host/index.d.ts", import: "./modules/preview-host/index.js"},
    "./package.json": "./package.json", "./tooling": "./tooling.mjs", "./styles": "./modules/apps/web/src/core/styles.css",
    "./api-test-host": {types: "./api-test-client.d.mts", import: "./api-test-client.mjs"}};
  for (const module of surface.modules) exports["./" + module.name] = {
    types: "./modules/" + module.source.replace(/\.tsx?$/u, ".d.ts"),
    import: "./modules/" + module.source.replace(/\.tsx?$/u, ".js"),
  };
  for (const style of surface.styles) exports["./styles/" + style.name] = "./modules/" + style.source;
  // Plugin previews historically imported the stable global stylesheet through
  // this subpath. Keep the alias explicit even when the surface manifest does
  // not enumerate the stylesheet as a named preview module.
  exports["./styles/global"] ??= "./modules/apps/web/src/core/styles.css";
  await fs.cp(path.join(root, "patches"), path.join(output, "patches"), {recursive: true});
  const patches = {
    "@codemirror/autocomplete@6.20.3": "patches/@codemirror__autocomplete@6.20.3.patch",
    "@tiptap/react@3.29.2": "patches/@tiptap__react@3.29.2.patch",
    "pdfjs-dist@6.1.200": "patches/pdfjs-dist@6.1.200.patch",
  };
  await fs.cp(path.join(root, "apps/web/public"), path.join(output, "public"), {recursive: true});
  const previewToolingSource = await fs.readFile(path.join(root, "preview-host/plugin-preview.mts"), "utf8");
  const previewTooling = stripTypeScriptTypes(previewToolingSource, {mode: "strip"});
  await fs.writeFile(path.join(output, "tooling.mjs"), previewTooling);
  for (const extension of ["mjs", "d.mts"]) {
    const sourceExtension = extension === "mjs" ? "mts" : extension;
    await fs.copyFile(path.join(root, "preview-host", "api-test-client." + sourceExtension), path.join(output, "api-test-client." + extension));
  }
  await fs.writeFile(path.join(output, "preview-host.json"), JSON.stringify({formatVersion: 1, version: metadata.version,
    sdkFacades: sdk.api.facades, modules: surface.modules, patches}, null, 2) + "\n");
  await fs.writeFile(path.join(output, "package.json"), JSON.stringify({name: "@research-assistant/workbench-preview",
    version: metadata.version, private: true, type: "module", files: ["modules", "public", "preview-host.json", "tooling.mjs", "patches", "api-test-client.mjs", "api-test-client.d.mts"], exports,
    dependencies: await resolveHostPackageDependencies(root, frontend)}, null, 2) + "\n");
  const archive = await packPreview({root, output, workDirectory, logDirectory});
  return {status: "passed", packageRoot: output, archive, version: metadata.version};
});
// A reused package needs the link as much as a new one, and so does the package
// a failed build leaves published: an install in between may have removed what
// it imports. The failure is reported; the build's own result stands.
const dependencies = await linkPreviewHostDependencies(root).catch((error: unknown) => {
  if (receipt.status === "passed") throw error;
  console.error(error instanceof Error ? error.message : String(error));
  return undefined;
});
console.log(JSON.stringify({status: receipt.status, cacheHit: receipt.cacheHit, output: receipt.output,
  buildKey: receipt.buildKey, artifactKey: receipt.artifactKey, receipt: receipt.receipt, dependencies}));
