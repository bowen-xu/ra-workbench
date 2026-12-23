// One page that activates several plugins together with the Workbench itself,
// each read from its own source tree, so that a change in any of them reaches
// the page without a build. The parent repository starts it for
// `pnpm plugins:dev <id> <id> …`; a plugin named alone keeps its own preview,
// which runs on the published host package. Nothing here is kept: the page and
// its entry are written under `.tmp` each time, from the directories given on
// the command line.
import {createHash} from "node:crypto";
import {existsSync} from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {createServer, loadConfigFromFile, type Plugin, type ViteDevServer} from "vite";
import {SHARED_WITH_HOST} from "../preview-host/plugin-preview.mts";

const workbench = await fs.realpath(new URL("../", import.meta.url));
const web = path.join(workbench, "apps", "web");
const generationRoot = path.join(workbench, ".tmp", "plugin-previews");
/** The preview host as a plugin's own preview imports it. Here each of its
 * entries is the Workbench source it is published from. */
const PREVIEW_HOST = "@research-assistant/workbench-preview";
/** What the page takes from the Workbench, as [module, export]. The modules are
 * named in the Workbench's preview surface; a page cannot start without them. */
const PAGE_HOST_MODULES: readonly (readonly [string, string])[] = [
  ["app-runtime", "selectAppRuntime"], ["app-runtime-provider", "AppRuntimeProvider"],
  ["production-workbench-root", "ProductionWorkbenchRoot"], ["developer-mode", "DeveloperModeProvider"],
  ["application-scrollbars", "ApplicationScrollbars"], ["preview-workbench", "PreviewWorkbench"],
  ["core-capabilities", "coreCapabilities"],
];
const PAGE_HOST_TAILWIND_STYLE = "tailwind";
const PAGE_HOST_STYLE = "global";
const WORKBENCH_TAILWIND_STYLE = path.join(web, "src", "core", "styles", "tailwind.css");

export interface PreviewPlugin {
  readonly directory: string;
  /** The package name, for the report. */
  readonly name: string;
  readonly version: string;
}
export interface PreviewArguments {
  readonly plugins: readonly string[];
  /** Asked for on the command line; held strictly. */
  readonly port?: number;
  /** The view the page opens on; the application's own choice when absent. */
  readonly view?: string;
}

export function parsePreviewArguments(argv: readonly string[]): PreviewArguments {
  const plugins: string[] = [];
  let port: number | undefined;
  let view: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === "--port" || argument === "--view") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`plugin_preview_argument_invalid: ${argument} needs a value`);
      if (argument === "--port") {
        port = Number(value);
        if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error(`plugin_preview_argument_invalid: --port ${value}`);
      } else view = value;
      index++;
    } else if (argument.startsWith("--")) throw new Error(`plugin_preview_argument_unknown: ${argument}`);
    else plugins.push(path.resolve(argument));
  }
  if (plugins.length < 2) throw new Error(`plugin_preview_plugins_missing: two or more plugin directories are needed, got ${plugins.length}`);
  if (new Set(plugins).size !== plugins.length) throw new Error(`plugin_preview_plugin_repeated: ${plugins.join(", ")}`);
  return {plugins, ...(port === undefined ? {} : {port}), ...(view === undefined ? {} : {view})};
}

/** What a plugin needs to be on this page. Its activation entry is
 * `src/index.ts`; `src/public/manifest.ts` exports its declaration and nothing
 * else that has an id. */
export async function readPreviewPlugin(directory: string): Promise<PreviewPlugin> {
  const real = await fs.realpath(directory);
  const missing = ["package.json", "src/index.ts", "src/public/manifest.ts"].filter(file => !existsSync(path.join(real, file)));
  if (missing.length > 0) throw new Error(`plugin_preview_entry_missing: ${directory}: ${missing.join(", ")}`);
  const metadata = JSON.parse(await fs.readFile(path.join(real, "package.json"), "utf8")) as {name?: unknown; version?: unknown};
  if (typeof metadata.name !== "string" || typeof metadata.version !== "string")
    throw new Error(`plugin_preview_package_invalid: ${directory}: no name and version`);
  return {directory: real, name: metadata.name, version: metadata.version};
}

export interface PreviewSurface {
  /** Published module name to the Workbench source it is published from. */
  readonly modules: Readonly<Record<string, string>>;
  /** Published stylesheet name to its source. */
  readonly styles: Readonly<Record<string, string>>;
}

/** The Workbench's preview surface: the names a plugin's own preview imports
 * from the preview host, each with the source it is published from. The page
 * needs every module it imports to be named there. */
export async function readPreviewSurface(): Promise<PreviewSurface> {
  const file = path.join(web, "previewHostSurface.json");
  const table = (entries: unknown, kind: string): Record<string, string> => {
    if (!Array.isArray(entries)) throw new Error(`plugin_preview_surface_invalid: ${file} lists no ${kind}`);
    const named: Record<string, string> = {};
    for (const entry of entries) {
      if (entry === null || typeof entry !== "object" || typeof (entry as {name?: unknown}).name !== "string" || typeof (entry as {source?: unknown}).source !== "string")
        throw new Error(`plugin_preview_surface_invalid: ${file} lists a ${kind.slice(0, -1)} without a name and source`);
      // Each source is named from the Workbench root.
      named[(entry as {name: string}).name] = path.join(workbench, (entry as {source: string}).source);
    }
    return named;
  };
  let listed: {modules?: unknown; styles?: unknown};
  try { listed = JSON.parse(await fs.readFile(file, "utf8")) as typeof listed; }
  catch { throw new Error(`plugin_preview_surface_missing: ${file} cannot be read`); }
  const surface: PreviewSurface = {modules: table(listed.modules, "modules"), styles: table(listed.styles, "styles")};
  for (const source of [...PAGE_HOST_MODULES.map(([name]) => surface.modules[name]), WORKBENCH_TAILWIND_STYLE, surface.styles[PAGE_HOST_STYLE]])
    if (source === undefined || !existsSync(source)) throw new Error(`plugin_preview_surface_missing: ${file} names no source for a module the page imports`);
  return surface;
}

const generationKey = (plugins: readonly PreviewPlugin[], view: string | undefined): string =>
  createHash("sha256").update(JSON.stringify([view ?? null, ...plugins.map(plugin => [plugin.directory, plugin.version])])).digest("hex").slice(0, 16);

/** A module specifier from one file to another, as Vite reads it. */
function specifier(from: string, to: string): string {
  const value = path.relative(from, to).split(path.sep).join("/");
  return value.startsWith(".") ? value : "./" + value;
}

export function combinedPreviewIndex({directory, plugins}: {readonly directory: string; readonly plugins: readonly PreviewPlugin[]}): string {
  const names = plugins.map(plugin => plugin.name).join(" + ");
  return "<!doctype html>\n<html lang=\"zh-CN\"><head><meta charset=\"UTF-8\" />"
    + "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />"
    + `<title>Workbench preview · ${names}</title></head>`
    + `<body><div id="root"></div><script type="module" src="/@fs${directory}/main.tsx"></script></body></html>\n`;
}

/** The page's module. It does what each plugin's own preview does for one
 * plugin, for every plugin named, in the order that their dependencies ask
 * for. It is served, never type-checked: Vite transpiles it. */
export function combinedPreviewMain({directory, plugins, view}: {readonly directory: string; readonly plugins: readonly PreviewPlugin[]; readonly view?: string}): string {
  const imports = plugins.flatMap((plugin, index) => [
    `import * as declaration${index} from ${JSON.stringify(specifier(directory, path.join(plugin.directory, "src", "public", "manifest.ts")))};`,
    `import * as plugin${index} from ${JSON.stringify(specifier(directory, path.join(plugin.directory, "src", "index.ts")))};`,
  ]);
  const catalog = plugins.map((plugin, index) =>
    `  {name: ${JSON.stringify(plugin.name)}, version: ${JSON.stringify(plugin.version)}, declaration: declaration${index}, load: () => plugin${index}},`).join("\n");
  const location = view === undefined ? "" : ` initialLocation={{view: ${JSON.stringify(view)}}}`;
  return `// Written by scripts/plugin-combined-preview.mts each time it starts.
import {createRoot} from "react-dom/client";
import {decodePluginManifest, WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import {resolveBuiltinPlugins} from "@research-assistant/workbench-sdk/composition";
${PAGE_HOST_MODULES.map(([name, exported]) => `import {${exported}} from "${PREVIEW_HOST}/${name}";`).join("\n")}
${imports.join("\n")}
import "${PREVIEW_HOST}/styles/${PAGE_HOST_TAILWIND_STYLE}";
import "${PREVIEW_HOST}/styles/${PAGE_HOST_STYLE}";

const catalog = [
${catalog}
];

// A declaration module exports one preview manifest (plus an optional
// *PackageManifest variant that adds desktop-packaged backend capabilities).
const declarationOf = item => {
  const entries = Object.entries(item.declaration)
    .filter(([, value]) => value !== null && typeof value === "object" && typeof value.id === "string");
  const found = entries.length > 1
    ? entries.filter(([name]) => !name.endsWith("PackageManifest"))
    : entries;
  if (found.length !== 1)
    throw new Error(\`plugin_preview_declaration_invalid: \${item.name}: src/public/manifest.ts exports \${entries.length} objects with an id, and has to export one preview manifest\`);
  return found[0][1];
};

async function loadPlugins() {
  const declared = catalog.map(item => ({item, manifest: decodePluginManifest({...declarationOf(item),
    formatVersion: 1, version: item.version, entry: "index.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME})}));
  const resolution = resolveBuiltinPlugins(declared.map(entry => entry.manifest), declared.map(entry => entry.manifest.id), coreCapabilities);
  const plugins = [];
  for (const manifest of resolution.activationOrder) {
    const entry = declared.find(candidate => candidate.manifest.id === manifest.id);
    if (!entry) throw new Error(\`plugin_preview_plugin_unlisted: \${manifest.id}\`);
    plugins.push({manifest, module: await entry.item.load(), entryUrl: "/plugin-sources/" + manifest.id + "/src/index.ts", styles: []});
  }
  return {plugins, bindings: resolution.bindings, unavailableOptional: resolution.unavailableOptional};
}

const runtime = {mode: "browser", storage: window.localStorage, gateways: {}, dispose() {}};
selectAppRuntime(runtime);
createRoot(document.getElementById("root")).render(<AppRuntimeProvider runtime={runtime}><DeveloperModeProvider>
  <ApplicationScrollbars/><ProductionWorkbenchRoot><PreviewWorkbench loadPlugins={loadPlugins}${location}/>
  </ProductionWorkbenchRoot></DeveloperModeProvider></AppRuntimeProvider>);
`;
}

/** The preview host's entries, answered with the Workbench source each is
 * published from, as a plugin's own preview is answered with the package. */
function workbenchSource(surface: PreviewSurface): Plugin {
  return {name: "plugin-combined-workbench-source", enforce: "pre", resolveId(id: string) {
    if (id === PREVIEW_HOST) return path.join(workbench, "preview-host", "index.ts");
    if (!id.startsWith(PREVIEW_HOST + "/")) return undefined;
    const [group, name] = id.slice(PREVIEW_HOST.length + 1).split("/");
    const source = group === "styles" && name === PAGE_HOST_TAILWIND_STYLE
      ? WORKBENCH_TAILWIND_STYLE
      : group === "styles" && name !== undefined ? surface.styles[name] : name === undefined ? surface.modules[group!] : undefined;
    if (source === undefined) this.error(`plugin_preview_surface_missing: the preview host publishes no ${id.slice(PREVIEW_HOST.length + 1)}`);
    return source;
  }};
}

/** Serves the written page in place of the Workbench's own. */
function pageServer(directory: string): Plugin {
  const page = path.join(directory, "index.html");
  return {name: "plugin-combined-page", configureServer(server) {
    // Before the Workbench's page is reached for the same address.
    server.middlewares.use((request, response, next) => {
      const url = request.url ?? "";
      if (url !== "/" && !url.startsWith("/?") && !url.startsWith("/index.html")) { next(); return; }
      void (async () => {
        try {
          response.setHeader("Content-Type", "text/html");
          response.setHeader("Cache-Control", "no-cache");
          response.end(await server.transformIndexHtml(url, await fs.readFile(page, "utf8"), url));
        } catch (cause) { next(cause); }
      })();
    });
  }};
}

/** Writes the page for this combination. It imports the Workbench and every
 * plugin by name or by path; nothing is resolved from this directory itself. */
async function writePage(plugins: readonly PreviewPlugin[], view: string | undefined): Promise<string> {
  const directory = path.join(generationRoot, generationKey(plugins, view));
  await fs.mkdir(directory, {recursive: true});
  await fs.writeFile(path.join(directory, "index.html"), combinedPreviewIndex({directory, plugins}));
  await fs.writeFile(path.join(directory, "main.tsx"), combinedPreviewMain({directory, plugins, ...(view === undefined ? {} : {view})}));
  return directory;
}

/** Where a plugin's packages are when they are linked from outside its
 * directory, so the dev server may serve them as well as its sources. */
async function linkedOutside(directory: string): Promise<string[]> {
  const modules = path.join(directory, "node_modules");
  const entries = await fs.readdir(modules, {withFileTypes: true}).catch(() => []);
  const roots: string[] = [];
  for (const entry of entries) {
    const names = entry.name.startsWith("@") && entry.isDirectory()
      ? (await fs.readdir(path.join(modules, entry.name)).catch(() => [])).map(name => entry.name + "/" + name) : [entry.name];
    for (const name of names) {
      const link = path.join(modules, name);
      if (!(await fs.lstat(link).catch(() => undefined))?.isSymbolicLink()) continue;
      const target = await fs.realpath(link).catch(() => undefined);
      if (target !== undefined && !target.startsWith(directory + path.sep)) roots.push(target);
    }
  }
  return roots;
}

export interface CombinedPreview {
  readonly server: ViteDevServer;
  readonly url: string;
  /** The directory the page was written to. */
  readonly directory: string;
}

/** Serves the page until the server is closed. It is the Workbench's own
 * development server with the plugins' source trees added: the port is the
 * usual one for a preview or the next free one, and a port that was asked for
 * is held strictly. */
export async function startCombinedPreview({plugins, port, view, optimizeDependencies = true}: {
  readonly plugins: readonly PreviewPlugin[];
  readonly port?: number;
  readonly view?: string;
  /** Off for a check that reads what the server would give a browser: the
   * first bundle of every dependency is not what it looks at. */
  readonly optimizeDependencies?: boolean;
}): Promise<CombinedPreview> {
  if (plugins.length < 2) throw new Error(`plugin_preview_plugins_missing: two or more plugins are needed, got ${plugins.length}`);
  const surface = await readPreviewSurface();
  const directory = await writePage(plugins, view);
  const roots = await Promise.all(plugins.map(plugin => linkedOutside(plugin.directory)));
  // The Workbench's development configuration as its own preview runs it.
  const loaded = await loadConfigFromFile({command: "serve", mode: "development"}, path.join(web, "vite.config.ts"), web);
  if (!loaded) throw new Error(`plugin_preview_config_missing: ${path.join(web, "vite.config.ts")}`);
  const config = loaded.config;
  const version = JSON.parse(await fs.readFile(path.join(workbench, "package.json"), "utf8")) as {version?: unknown};
  // A configuration lists its plugins possibly nested and possibly as false.
  const configured = Array.isArray(config.plugins) ? (config.plugins as unknown[]).flat(Infinity) : [];
  const pluginsOf = configured.filter((plugin): plugin is Plugin => plugin !== null && plugin !== undefined && typeof plugin === "object" && "name" in plugin);
  // A port given here was not asked for on the command line, so the
  // configuration's notice of another one than the usual would not be true.
  const withoutNotice = port === undefined ? pluginsOf : pluginsOf.filter(plugin => plugin.name !== "workbench-preview-port");
  const server = await createServer({...config, configFile: false, root: web, envDir: false, cacheDir: path.join(directory, ".vite"),
    plugins: [...withoutNotice, workbenchSource(surface), pageServer(directory)],
    define: {...config.define, __APP_VERSION__: JSON.stringify(typeof version.version === "string" ? version.version : "0.0.0")},
    // A plugin's sources share the packages the Workbench has, as a plugin's
    // own preview shares them with the host package.
    resolve: {...config.resolve, dedupe: [...[config.resolve?.dedupe ?? []].flat(), ...SHARED_WITH_HOST]},
    optimizeDeps: {...config.optimizeDeps, exclude: [...[config.optimizeDeps?.exclude ?? []].flat(), PREVIEW_HOST, "@research-assistant/workbench-sdk"],
      ...(optimizeDependencies ? {} : {include: [], noDiscovery: true})},
    server: {...config.server, host: "127.0.0.1", ...(port === undefined ? {} : {port, strictPort: true}),
      fs: {...config.server?.fs, allow: [workbench, ...plugins.map(plugin => plugin.directory), ...roots.flat()]},
      watch: {...config.server?.watch, ignored: [...[config.server?.watch?.ignored ?? []].flat(), "**/.tmp/**", "**/.cache/**"]}}});
  try { await server.listen(); }
  catch (cause) { await server.close(); throw cause; }
  const address = server.httpServer?.address();
  const served = address !== null && typeof address === "object" ? address.port : port;
  return {server, url: `http://127.0.0.1:${served}/`, directory};
}

const report = (plugins: readonly PreviewPlugin[], url: string): void => {
  console.log(`[plugin-preview] ${plugins.map(plugin => plugin.name).join(" + ")}`);
  console.log(`[plugin-preview] ${url}`);
};

if (import.meta.main) {
  try {
    const arguments_ = parsePreviewArguments(process.argv.slice(2));
    const plugins: PreviewPlugin[] = [];
    for (const directory of arguments_.plugins) plugins.push(await readPreviewPlugin(directory));
    const preview = await startCombinedPreview({plugins, ...("port" in arguments_ ? {port: arguments_.port} : {}), ...("view" in arguments_ ? {view: arguments_.view} : {})});
    report(plugins, preview.url);
    let stopping = false;
    const stop = (): void => {
      if (stopping) return;
      stopping = true;
      // Closing waits for a bundle of dependencies that has begun; a terminal
      // is not kept for that. What was bundled so far is redone next time.
      const grace = setTimeout(() => process.exit(0), 5000);
      grace.unref();
      void preview.server.close().finally(() => process.exit(0));
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    process.exit(1);
  }
}
