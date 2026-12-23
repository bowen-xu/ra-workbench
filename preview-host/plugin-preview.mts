import fs from "node:fs/promises";
import {existsSync, readFileSync, realpathSync} from "node:fs";
import path from "node:path";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";

type BuildContext = {readonly workDirectory: string; readonly output: string; readonly logDirectory: string};
type CachedBuild = (options: {readonly root: string; readonly kind: string; readonly args?: readonly string[]; readonly inputs: readonly string[]}, run: (context: BuildContext) => Promise<unknown>) => Promise<unknown>;
interface PreviewModuleOptions {
  root: string; config: string; sourceRoots: readonly string[]; output: string;
  workDirectory: string; logDirectory: string; entryFiles?: readonly string[];
}
interface PreviewEntry {readonly name: string; readonly source: string;}
interface PreviewMetadata {
  readonly name: string;
  readonly version: string;
  readonly dependencies?: Record<string, string>;
  readonly previewAliases?: readonly string[];
}
interface SdkFacade {readonly name: string; readonly source: string;}
interface PreviewHostMetadata {readonly version: string; readonly sdkFacades: readonly SdkFacade[];}
interface ResolveContext {resolve(id: string, importer?: string, options?: {skipSelf?: boolean}): string | Promise<string | undefined> | undefined;}

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const ignored = new Set(["node_modules", ".dependencies", ".cache", "artifacts", "build", "dist"]);
const asset = /\.(?:css|json|svg|png|jpe?g|gif|webp|md|woff2?|ttf|otf|wasm)$/u;
/** The packages that have to be one copy for a plugin's sources and the
 * Workbench they run on: the editors, their state and what the SDK holds. */
export const SHARED_WITH_HOST: readonly string[] = ["react", "react-dom", "@research-assistant/core", "@research-assistant/data", "@research-assistant/workbench-sdk",
  "@tiptap/pm", "@blocknote/core", "@blocknote/react", "@blocknote/ariakit", "@ariakit/react", "sonner", "@codemirror/state", "@codemirror/view", "@codemirror/autocomplete", "@codemirror/language",
  "@codemirror/merge", "@codemirror/commands", "@codemirror/search", "@tiptap/core", "pdfjs-dist"];

const DEFAULT_PREVIEW_PORT = 5173;
const REACT_ENTRIES = /^react(?:-dom)?\//u;
const PDFJS_ASSET_PREFIX = "/pdfjs/";
const PDFJS_ASSET_DIRS = new Set(["wasm", "cmaps", "standard_fonts", "iccs"]);
const CORE_FONT_RESOURCE_PREFIXES = ["/resources/fonts/", "/resources/note-pdf-fonts/"] as const;
const PDFJS_ASSET_MIME: Readonly<Record<string, string>> = {
  ".wasm": "application/wasm",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".bcmap": "application/octet-stream",
  ".pfb": "application/octet-stream",
  ".icc": "application/octet-stream",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function createPreviewFontAssetsPlugin(publicRoot: string) {
  const middleware = (
    request: {readonly url?: string; readonly method?: string},
    response: {statusCode: number; setHeader(name: string, value: string): void; end(body?: Uint8Array | string): void},
    next: (error?: unknown) => void,
  ): void => {
    const url = request.url;
    if (url === undefined || !CORE_FONT_RESOURCE_PREFIXES.some(prefix => url.startsWith(prefix))) { next(); return; }
    if (request.method !== "GET" && request.method !== "HEAD") { response.statusCode = 405; response.end(); return; }
    let pathname: string;
    try { pathname = decodeURIComponent(new URL(url, "http://127.0.0.1").pathname); }
    catch { response.statusCode = 403; response.end("FONT_ASSET_DENIED"); return; }
    const relative = pathname.replace(/^\/+/u, "");
    const resourcesRoot = path.resolve(publicRoot, "resources");
    const target = path.resolve(publicRoot, relative);
    if (!target.startsWith(resourcesRoot + path.sep)) { response.statusCode = 403; response.end("FONT_ASSET_DENIED"); return; }
    void fs.readFile(target).then(
      bytes => {
        response.statusCode = 200;
        response.setHeader("Content-Type", PDFJS_ASSET_MIME[path.extname(target).toLowerCase()] ?? "application/octet-stream");
        response.setHeader("Content-Length", String(bytes.byteLength));
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.end(request.method === "HEAD" ? undefined : bytes);
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "EISDIR") { next(); return; }
        next(error);
      },
    );
  };
  return {
    name: "preview-font-assets",
    configureServer(server: {readonly middlewares: {use(handler: typeof middleware): void}}): void {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server: {readonly middlewares: {use(handler: typeof middleware): void}}): void {
      server.middlewares.use(middleware);
    },
  };
}

function createPreviewPdfjsAssetsPlugin(pdfjsRoot: string) {
  const middleware = (
    request: {readonly url?: string; readonly method?: string},
    response: {statusCode: number; setHeader(name: string, value: string): void; end(body?: Uint8Array | string): void},
    next: (error?: unknown) => void,
  ): void => {
    const url = request.url;
    if (url === undefined || !url.startsWith(PDFJS_ASSET_PREFIX)) { next(); return; }
    if (request.method !== "GET" && request.method !== "HEAD") { response.statusCode = 405; response.end(); return; }
    let pathname: string;
    try { pathname = decodeURIComponent(new URL(url, "http://127.0.0.1").pathname); }
    catch { response.statusCode = 403; response.end("PDFJS_ASSET_DENIED"); return; }
    const relative = pathname.slice(PDFJS_ASSET_PREFIX.length);
    const slash = relative.indexOf("/");
    const directory = slash > 0 ? relative.slice(0, slash) : "";
    const subPath = slash > 0 ? relative.slice(slash + 1) : "";
    if (!PDFJS_ASSET_DIRS.has(directory) || subPath.length === 0) { response.statusCode = 403; response.end("PDFJS_ASSET_DENIED"); return; }
    const dirRoot = path.resolve(pdfjsRoot, directory);
    const target = path.resolve(dirRoot, subPath);
    if (!target.startsWith(dirRoot + path.sep)) { response.statusCode = 403; response.end("PDFJS_ASSET_DENIED"); return; }
    void fs.readFile(target).then(
      bytes => {
        response.statusCode = 200;
        response.setHeader("Content-Type", PDFJS_ASSET_MIME[path.extname(target).toLowerCase()] ?? "application/octet-stream");
        response.setHeader("Content-Length", String(bytes.byteLength));
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.end(request.method === "HEAD" ? undefined : bytes);
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "EISDIR") { response.statusCode = 404; response.end("PDFJS_ASSET_NOT_FOUND"); return; }
        next(error);
      },
    );
  };
  return {
    name: "preview-pdfjs-assets",
    configureServer(server: {readonly middlewares: {use(handler: typeof middleware): void}}): void {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server: {readonly middlewares: {use(handler: typeof middleware): void}}): void {
      server.middlewares.use(middleware);
    },
  };
}
// Vite does not tell a configuration what its command line asked for.
const portRequested = (): boolean => process.argv.slice(2).some(argument => /^(?:--port(?:=|$)|--strictPort$)/u.test(argument));
/** Says so when the preview could not take its usual port and took another.
 * The banner Vite prints next carries the address. */
const portNotice = {
  name: "plugin-preview-port",
  configureServer(server: {readonly httpServer?: {once(event: "listening", listener: () => void): unknown; address(): string | {readonly port: number} | null}}): void {
    server.httpServer?.once("listening", () => {
      const address = server.httpServer?.address();
      const port = address !== null && typeof address === "object" ? address.port : undefined;
      if (!portRequested() && port !== undefined && port !== DEFAULT_PREVIEW_PORT) console.log(`[preview] port ${DEFAULT_PREVIEW_PORT} is in use; using port ${port}`);
    });
  },
};

async function files(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, {withFileTypes: true});
  const nested: string[][] = await Promise.all(entries.filter(entry => !ignored.has(entry.name)).map(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error("preview_source_symlink: " + file);
    return entry.isDirectory() ? files(file) : [file];
  }));
  return nested.flat();
}

async function resolveTsconfigPaths(configPath: string): Promise<{readonly base: string; readonly paths: Readonly<Record<string, readonly string[]>>} | undefined> {
  let current = path.resolve(configPath);
  let childBaseUrl: string | undefined;
  const visited = new Set<string>();
  while (!visited.has(current)) {
    visited.add(current);
    const parsed = JSON.parse(await fs.readFile(current, "utf8")) as {
      extends?: string | readonly string[];
      compilerOptions?: {baseUrl?: string; paths?: Record<string, readonly string[]>};
    };
    const dir = path.dirname(current);
    if (childBaseUrl === undefined && typeof parsed.compilerOptions?.baseUrl === "string") {
      childBaseUrl = path.resolve(dir, parsed.compilerOptions.baseUrl);
    }
    if (parsed.compilerOptions?.paths) {
      return {base: childBaseUrl ?? dir, paths: parsed.compilerOptions.paths};
    }
    const parent = Array.isArray(parsed.extends) ? parsed.extends[0] : parsed.extends;
    if (typeof parent !== "string") return undefined;
    current = path.resolve(dir, parent);
    if (!current.endsWith(".json") && existsSync(current + ".json")) current += ".json";
  }
  return undefined;
}

async function isFile(file: string): Promise<boolean> {
  return fs.stat(file).then(value => value.isFile(), () => false);
}

async function rewriteTsconfigPathImports(
  emittedFiles: readonly string[],
  root: string,
  output: string,
  configPaths: {readonly base: string; readonly paths: Readonly<Record<string, readonly string[]>>},
): Promise<void> {
  const entries = Object.entries(configPaths.paths);
  const pattern = /(\b(?:from|export)\s*|\bimport\s*(?:\(\s*)?)(["'])([^"'\n]+)\2/gu;
  for (const file of emittedFiles) {
    const original = await fs.readFile(file, "utf8");
    const isDeclaration = file.endsWith(".d.ts");
    let text = original;
    let changed = false;
    const matches = [...original.matchAll(pattern)];
    for (const match of matches) {
      const prefix = match[1];
      const quote = match[2];
      const rawSpecifier = match[3];
      if (prefix === undefined || quote === undefined || rawSpecifier === undefined) continue;
      if (rawSpecifier.startsWith(".")) continue;
      const queryIndex = rawSpecifier.search(/[?#]/u);
      const specifier = queryIndex === -1 ? rawSpecifier : rawSpecifier.slice(0, queryIndex);
      const suffixQuery = queryIndex === -1 ? "" : rawSpecifier.slice(queryIndex);
      let resolved: string | undefined;
      let matchedAlias = false;
      for (const [aliasPattern, targets] of entries) {
        const star = aliasPattern.indexOf("*");
        let matched: string | undefined;
        if (star === -1) {
          if (specifier === aliasPattern) matched = "";
        } else {
          const head = aliasPattern.slice(0, star);
          const tail = aliasPattern.slice(star + 1);
          if (specifier.startsWith(head) && specifier.endsWith(tail) && specifier.length >= head.length + tail.length) {
            matched = specifier.slice(head.length, tail.length ? -tail.length : undefined);
          }
        }
        if (matched === undefined) continue;
        matchedAlias = true;
        for (const target of targets) {
          const mapped = star === -1 ? target : target.replace("*", matched);
          const sourceTarget = path.resolve(configPaths.base, mapped);
          if (!sourceTarget.startsWith(root + path.sep)) continue;
          const outputTarget = path.join(output, path.relative(root, sourceTarget));
          const candidates: readonly {readonly check: string; readonly emit: string}[] = isDeclaration
            ? [
              {check: outputTarget + ".d.ts", emit: outputTarget + ".js"},
              {check: outputTarget + ".js", emit: outputTarget + ".js"},
              {check: path.join(outputTarget, "index.d.ts"), emit: path.join(outputTarget, "index.js")},
              {check: path.join(outputTarget, "index.js"), emit: path.join(outputTarget, "index.js")},
              {check: outputTarget, emit: outputTarget},
            ]
            : [
              {check: outputTarget + ".js", emit: outputTarget + ".js"},
              {check: path.join(outputTarget, "index.js"), emit: path.join(outputTarget, "index.js")},
              {check: outputTarget, emit: outputTarget},
            ];
          for (const candidate of candidates) {
            if (await isFile(candidate.check)) {
              let relative = path.relative(path.dirname(file), candidate.emit).split(path.sep).join("/");
              if (!relative.startsWith(".")) relative = "./" + relative;
              resolved = relative + suffixQuery;
              break;
            }
          }
          if (resolved !== undefined) break;
        }
        if (resolved !== undefined) break;
      }
      if (matchedAlias && resolved === undefined) {
        throw new Error("preview_resource_missing: " + path.relative(output, file) + " -> " + rawSpecifier);
      }
      if (resolved !== undefined) {
        text = text.replace(match[0], `${prefix}${quote}${resolved}${quote}`);
        changed = true;
      }
    }
    if (changed && text !== original) await fs.writeFile(file, text);
  }
}

/** Emit an immutable ESM snapshot, retaining real module identities and mocks. */
export async function emitPreviewModules({root, config, sourceRoots, output, workDirectory, logDirectory, entryFiles = []}: PreviewModuleOptions): Promise<string[]> {
  root = path.resolve(root);
  const require = createRequire(path.join(root, "package.json"));
  const sources = (await Promise.all(sourceRoots.map((source: string) => files(path.join(root, source))))).flat();
  const configured = JSON.parse(await fs.readFile(config, "utf8")) as {files?: readonly string[]};
  const workers = sources.filter((file: string) => /(?:\.worker|Worker)\.ts$/u.test(file) && !file.includes(".test."));
  const generated = path.join(workDirectory, "tsconfig.json");
  await fs.writeFile(generated, JSON.stringify({extends: config, compilerOptions: {
    composite: false, declaration: true, declarationMap: false, sourceMap: false,
    emitDeclarationOnly: false, noEmit: false, rewriteRelativeImportExtensions: true,
    allowImportingTsExtensions: true, noUncheckedSideEffectImports: false, resolveJsonModule: true, outDir: output, rootDir: root,
  }, files: [...(configured.files ?? []).map(file => path.resolve(path.dirname(config), file)), ...workers, ...entryFiles], include: []}, null, 2));
  console.error(`[preview] compiling modules · ${logDirectory}`);
  const typescriptEntry = require.resolve("typescript");
  const typescriptRoot = path.dirname(path.dirname(typescriptEntry));
  const result = spawnSync(process.execPath, [path.join(typescriptRoot, "bin", "tsc"), "-p", generated], {cwd: root, encoding: "utf8"});
  await fs.writeFile(path.join(logDirectory, "modules.log"), (result.stdout ?? "") + (result.stderr ?? ""));
  if (result.status !== 0) throw new Error(`preview_modules_failed: ${result.stdout ?? ""}${result.stderr ?? ""}`);
  const listed = spawnSync(process.execPath, [path.join(typescriptRoot, "bin", "tsc"), "-p", generated, "--listFilesOnly"], {cwd: root, encoding: "utf8"});
  if (listed.status !== 0) throw new Error("preview_source_inventory_failed");
  for (const file of listed.stdout.split(/\r?\n/u).filter((file: string) => /\.tsx?$/u.test(file) && !file.endsWith(".d.ts"))) {
    if (!file.startsWith(root + path.sep) && !file.includes("/node_modules/") && !file.includes("/.dependencies/")) {
      throw new Error("preview_private_source_dependency: " + file);
    }
  }
  // Assets, declarations and the generated scripts: a dev server resolves the
  // generated files by name, and the note query engine's module wrapper is `.mjs`.
  for (const file of sources.filter((file: string) => (asset.test(file) || file.endsWith(".d.ts") || file.includes("/.generated/") && /\.m?js$/u.test(file))
    && !/^(?:package|tsconfig[^/]*|public-modules)\.json$/u.test(path.basename(file)))) {
    const target = path.join(output, path.relative(root, file));
    await fs.mkdir(path.dirname(target), {recursive: true});
    await fs.copyFile(file, target);
  }
  const configPaths = await resolveTsconfigPaths(config);
  if (configPaths) {
    const emitted = (await files(output)).filter((file: string) => file.endsWith(".js") || file.endsWith(".d.ts"));
    await rewriteTsconfigPathImports(emitted, root, output, configPaths);
  }
  // TypeScript keeps source extensions in declaration imports when emitting a
  // snapshot with `rewriteRelativeImportExtensions`. The preview package only
  // contains the emitted JavaScript and declarations, so a `.ts`/`.tsx`
  // specifier would resolve to a missing source file for downstream consumers
  // and degrade the imported API to `any`. Keep declaration imports aligned
  // with the emitted `.js` modules just like the runtime output above.
  for (const file of (await files(output)).filter((file: string) => file.endsWith(".d.ts"))) {
    const original = await fs.readFile(file, "utf8");
    const text = original.replace(/(["'])(\.\.?\/[^"'\n]+)\.(?:mts|cts|tsx?|d\.ts)\1/gu, "$1$2.js$1");
    if (text !== original) await fs.writeFile(file, text);
  }
  for (const file of (await files(output)).filter((file: string) => file.endsWith(".js"))) {
    const original = await fs.readFile(file, "utf8");
    const updates = [...original.matchAll(/new URL\((['"])([^'"\n]+\.tsx?)\1,\s*import\.meta\.url\)/gu)];
    let text = original;
    for (const match of updates) {
      const relative = match[2];
      if (relative === undefined) continue;
      const rewritten = relative.replace(/\.tsx?$/u, ".js");
      await fs.access(path.resolve(path.dirname(file), rewritten));
      text = text.replace(match[0], `new URL(${JSON.stringify(rewritten)}, import.meta.url)`);
    }
    if (text !== original) await fs.writeFile(file, text);
  }
  const metadataFiles = (await files(output)).filter((file: string) => path.basename(file) === "package.json");
  if (metadataFiles.length) {
    for (const file of (await files(output)).filter((file: string) => /\.(?:js|ts)$/u.test(file))) {
      const original = await fs.readFile(file, "utf8");
      let text = original;
      for (const match of original.matchAll(/(["'])((?:\.\.?\/)[^"'\n]*package\.json)\1/gu)) {
        const relative = match[2];
        if (relative === undefined) continue;
        const target = path.resolve(path.dirname(file), relative);
        if (!metadataFiles.includes(target)) continue;
        const replacement = relative.replace(/package\.json$/u, "package-metadata.json");
        text = text.replace(match[0], JSON.stringify(replacement));
      }
      if (text !== original) await fs.writeFile(file, text);
    }
    for (const file of metadataFiles) await fs.rename(file, path.join(path.dirname(file), "package-metadata.json"));
  }
  for (const file of (await files(output)).filter((file: string) => file.endsWith(".js"))) {
    const text = await fs.readFile(file, "utf8");
    const imports = [...text.matchAll(/\bimport\s*(?:\(\s*)?["']([^"']+)["']/gu),
      ...text.matchAll(/\b(?:from|export)\s*["']([^"']+)["']/gu),
      ...text.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/gu)];
    for (const imported of imports) {
      const specifier = imported[1]?.split(/[?#]/u)[0];
      if (specifier === undefined) continue;
      if (!specifier.startsWith(".")) continue;
      const target = path.resolve(path.dirname(file), specifier);
      const candidates = [target, target + ".js", path.join(target, "index.js")];
      if (!(await Promise.all(candidates.map(file => fs.stat(file).then(value => value.isFile(), () => false)))).some(Boolean)) {
        throw new Error("preview_resource_missing: " + path.relative(output, file) + " -> " + specifier);
      }
    }
  }
  return sources;
}

export async function packPreview({root, output, workDirectory, logDirectory}: BuildContext & {readonly root: string}): Promise<string> {
  console.error("[preview] packing developer artifact");
  const result = spawnSync("pnpm", ["--dir", output, "pack", "--pack-destination", workDirectory], {cwd: root, encoding: "utf8"});
  await fs.writeFile(path.join(logDirectory, "pack.log"), (result.stdout ?? "") + (result.stderr ?? ""));
  if (result.status !== 0) throw new Error(`preview_pack_failed: ${(result.stderr || result.stdout || "").trim()}`);
  const archive = (await fs.readdir(workDirectory)).find(file => file.endsWith(".tgz"));
  if (!archive) throw new Error("preview_archive_missing");
  await fs.copyFile(path.join(workDirectory, archive), path.join(output, archive));
  return archive;
}

/** Each producer publishes its explicit preview module entries. */
export async function buildPluginPreview({root, withCachedBuild}: {readonly root: string; readonly withCachedBuild: CachedBuild}): Promise<unknown> {
  const preview = path.join(root, "preview");
  const metadata = JSON.parse(await fs.readFile(path.join(preview, "package.json"), "utf8")) as PreviewMetadata;
  const entries = JSON.parse(await fs.readFile(path.join(preview, "public-modules.json"), "utf8")) as PreviewEntry[];
  const archives = (await fs.readdir(path.join(preview, ".dependencies"))).filter((file: string) => file.endsWith(".tgz")).sort();
  const dependencies = await Promise.all(archives.map(async (file: string) => file + ":" + sha(await fs.readFile(path.join(preview, ".dependencies", file)))));
  // The preview package consumes the Workbench preview host through a local
  // link. Include the resolved tooling bytes in the cache key so a rebuilt
  // host (for example, a declaration-rewrite fix) cannot reuse an artifact
  // generated by the previous host implementation.
  const require = createRequire(path.join(root, "package.json"));
  const previewTooling = require.resolve("@research-assistant/workbench-preview/tooling");
  dependencies.push("preview-tooling:" + sha(await fs.readFile(previewTooling)));
  return withCachedBuild({root, kind: "preview", args: dependencies,
    inputs: ["src", "preview", "package.json", "pnpm-lock.yaml"]}, async ({workDirectory, output, logDirectory}: BuildContext) => {
    await emitPreviewModules({root, config: path.join(preview, "tsconfig.json"), sourceRoots: ["src", "preview"],
      output: path.join(output, "modules"), workDirectory, logDirectory});
    const exports: Record<string, unknown> = {".": {types: "./modules/preview/public.d.ts", import: "./modules/preview/public.js"}, "./package.json": "./package.json"};
    for (const entry of entries) exports["./" + entry.name] = /\.tsx?$/u.test(entry.source) ? {
      types: "./modules/" + entry.source.replace(/\.tsx?$/u, ".d.ts"),
      import: "./modules/" + entry.source.replace(/\.tsx?$/u, ".js"),
    } : "./modules/" + entry.source;
    const dependencies: Record<string, string> = {...metadata.dependencies};
    for (const [name, specifier] of Object.entries(dependencies)) if (specifier.startsWith("link:")) {
      const linked = JSON.parse(await fs.readFile(path.join(preview, specifier.slice(5), "package.json"), "utf8"));
      dependencies[name] = linked.version;
    }
    await fs.writeFile(path.join(output, "package.json"), JSON.stringify({name: metadata.name, version: metadata.version,
      private: true, type: "module", files: ["modules"], dependencies, exports}, null, 2) + "\n");
    const archive = await packPreview({root, output, workDirectory, logDirectory});
    return {status: "passed", packageRoot: output, archive, version: metadata.version};
  });
}

/** Bind SDK and developer APIs to one compiled Workbench snapshot. */
/** The nearest package directory the host resolves its third-party packages
 * from, as its real store, so the dev server may serve those files. */
export function hostDependencies(host: string): string[] {
  for (let cursor = host; cursor !== path.dirname(cursor); cursor = path.dirname(cursor)) {
    const modules = path.join(cursor, "node_modules");
    if (existsSync(modules)) return [path.dirname(realpathSync(modules))];
  }
  return [];
}

/** Resolve the linked preview host through the filesystem directly before
 * falling back to Node's CJS resolver, because Node caches `Module._pathCache`
 * and `Module._realpathCache` for the lifetime of the process — an in-process
 * Vite config reload after `preview-host:link` would otherwise stay pinned to
 * the previous content-addressed host snapshot. */
function resolvePreviewHostRoot(preview: string, require: NodeJS.Require): string {
  const direct = path.join(preview, "node_modules/@research-assistant/workbench-preview");
  if (existsSync(path.join(direct, "package.json"))) return realpathSync(direct);
  return path.dirname(require.resolve("@research-assistant/workbench-preview/package.json"));
}

export async function createPluginPreviewConfig({root, previewDirectory = path.join(root, "preview")}: {readonly root: string; readonly previewDirectory?: string}) {
  const preview = previewDirectory;
  const require = createRequire(path.join(preview, "package.json"));
  const host = resolvePreviewHostRoot(preview, require);
  const metadata = JSON.parse(await fs.readFile(path.join(host, "preview-host.json"), "utf8")) as PreviewHostMetadata;
  const own = JSON.parse(await fs.readFile(path.join(preview, "package.json"), "utf8")) as PreviewMetadata;
  const entries = JSON.parse(await fs.readFile(path.join(preview, "public-modules.json"), "utf8")) as PreviewEntry[];
  // A preview owns any earlier public package aliases; the host only resolves
  // entries the producer publishes in its existing public-modules inventory.
  const aliases = own.previewAliases ?? [];
  if (!Array.isArray(aliases) || aliases.length > 16 || aliases.some(alias => typeof alias !== "string"
    || !/^(?:@[a-z0-9_-]+\/)?[a-z0-9_-]+$/u.test(alias)) || new Set([own.name, ...aliases]).size !== aliases.length + 1) {
    throw new Error("preview_package_aliases_invalid");
  }
  const publicNames = [own.name, ...aliases];
  const hostRequire = createRequire(path.join(host, "package.json"));
  const dependency = (name: string): string => {
    try { return hostRequire.resolve(name); }
    catch { return require.resolve(name); }
  };
  const importTarget = (value: unknown): string | undefined => {
    if (typeof value === "string") return value;
    if (!value || typeof value !== "object") return undefined;
    const conditional = value as {import?: unknown; default?: unknown; require?: unknown};
    return importTarget(conditional.import ?? conditional.default ?? conditional.require);
  };
  const dependencyDirectories: Record<string, string> = {};
  const dependencyExports: Record<string, Record<string, unknown> | undefined> = {};
  const dependencyAliases = Object.keys(own.dependencies ?? {}).filter(name => !name.endsWith("-preview") && !name.startsWith("@research-assistant/")
    && !["@research-assistant/workbench-preview", "@research-assistant/workbench-sdk"].includes(name)).reduce<Record<string, string>>((aliases, name) => {
      try {
        let packageDirectory: string;
        try { packageDirectory = path.dirname(require.resolve(name + "/package.json")); }
        catch {
          let cursor = path.dirname(require.resolve(name, {paths: [preview]}));
          while (!existsSync(path.join(cursor, "package.json")) && cursor !== path.dirname(cursor)) cursor = path.dirname(cursor);
          packageDirectory = cursor;
        }
        const packageJson = JSON.parse(readFileSync(path.join(packageDirectory, "package.json"), "utf8")) as {
          module?: string;
          exports?: Record<string, unknown>;
        };
        dependencyDirectories[name] = packageDirectory;
        dependencyExports[name] = packageJson.exports;
        for (const suffix of ["/style.css", "/fonts/inter.css", "/extensions"]) {
          const exported = packageJson.exports?.["." + suffix];
          const target = importTarget(exported);
          if (target) aliases[name + suffix] = path.resolve(packageDirectory, target);
          else {
            try { aliases[name + suffix] = require.resolve(name + suffix); }
            catch { const asset = path.join(packageDirectory, suffix.slice(1)); if (existsSync(asset)) aliases[name + suffix] = asset; }
          }
        }
        const rootExport = packageJson.exports?.["."];
        const rootTarget = importTarget(rootExport);
        aliases[name + "$"] = rootTarget ? path.resolve(packageDirectory, rootTarget)
          : typeof packageJson.module === "string" ? path.resolve(packageDirectory, packageJson.module) : packageDirectory;
      } catch { /* Optional dependency is resolved by Vite normally. */ }
      return aliases;
    }, {});
  const {default: react} = await import(pathToFileURL(dependency("@vitejs/plugin-react")).href);
  const pdfjsRoot = path.dirname(dependency("pdfjs-dist/package.json"));
  const exported = (packageDirectory: string, subpath: string): string => {
    const value = (JSON.parse(readFileSync(path.join(packageDirectory, "package.json"), "utf8")) as {exports?: Record<string, string | {import?: string}>}).exports?.[subpath];
    const target = typeof value === "string" ? value : value?.import;
    if (!target) throw new Error("preview_public_entry_missing: " + subpath);
    return path.resolve(packageDirectory, target);
  };
  async function resolvePublic(this: ResolveContext, id: string, importer: string | undefined): Promise<string | undefined> {
    const publicName = publicNames.find(name => id === name || id.startsWith(name + "/"));
    if (id === own.name) return path.join(preview, "public.ts");
    if (publicName !== undefined) {
      const entry = entries.find((entry: PreviewEntry) => entry.name === id.slice(publicName.length + 1));
      if (entry) return path.join(root, entry.source);
    }
    if (id.startsWith("@research-assistant/workbench-sdk/")) {
      const facade = metadata.sdkFacades.find((facade: SdkFacade) => facade.name === id.slice("@research-assistant/workbench-sdk/".length));
      if (facade?.source.startsWith("apps/")) return path.join(host, "modules", facade.source.replace(/\.tsx?$/u, ".js"));
      if (facade) return this.resolve(facade.source, importer, {skipSelf: true});
    }
    if (id.startsWith("@research-assistant/workbench-preview/")) {
      return exported(host, "./" + id.slice("@research-assistant/workbench-preview/".length));
    }
    if (id.startsWith("/preview-core/")) return exported(host, "./" + id.slice("/preview-core/".length).replace(/\.js$/u, ""));
    if (id.startsWith("/preview-api/")) {
      const [name, ...rest] = id.slice("/preview-api/".length).replace(/\.js$/u, "").split("/");
      const packageName = "@research-assistant/" + name + "-preview";
      const subpath = rest.length ? "./" + rest.join("/") : ".";
      if (packageName === own.name) {
        if (subpath === ".") return path.join(preview, "public.ts");
        const entry = entries.find((entry: PreviewEntry) => "./" + entry.name === subpath);
        if (!entry) throw new Error("preview_public_entry_missing: " + subpath);
        return path.join(root, entry.source);
      }
      return exported(path.dirname(require.resolve(packageName + "/package.json")), subpath);
    }
  };
  return {
    root: preview, publicDir: path.join(host, "public"), clearScreen: false,
    define: {__APP_VERSION__: JSON.stringify(metadata.version), __RUNTIME_PLUGINS__: false},
    plugins: [react(), portNotice, createPreviewPdfjsAssetsPlugin(pdfjsRoot), createPreviewFontAssetsPlugin(path.join(host, "public")), {name: "dependency-preview-bindings", enforce: "pre", resolveId(id: string) {
      // React ships CommonJS. Bound to its file, a named import has nothing to
      // bind to and the page stays blank; the dependency optimizer wraps it.
      if (REACT_ENTRIES.test(id)) return undefined;
      for (const [name, packageDirectory] of Object.entries(dependencyDirectories)) {
        if (!id.startsWith(name + "/")) continue;
        const subpath = id.slice(name.length + 1);
        const exported = importTarget(dependencyExports[name]?.["./" + subpath]);
        if (exported) return path.resolve(packageDirectory, exported);
        const candidate = path.resolve(packageDirectory, subpath);
        if (existsSync(candidate)) return candidate;
        if (existsSync(candidate + ".js")) return candidate + ".js";
        if (existsSync(candidate + ".mjs")) return candidate + ".mjs";
        if (existsSync(candidate + ".css")) return candidate + ".css";
      }
      return undefined;
    }}, {name: "public-workbench-preview-bindings", enforce: "pre", resolveId: resolvePublic}],
    optimizeDeps: {
      include: [
        "@research-assistant/workbench-preview > @blocknote/core",
        "@research-assistant/workbench-preview > @blocknote/core/extensions",
        "@research-assistant/workbench-preview > @blocknote/core/locales",
        "@research-assistant/workbench-preview > @blocknote/react",
        "@research-assistant/workbench-preview > @blocknote/ariakit",
        "@research-assistant/workbench-preview > @blocknote/core > fast-deep-equal",
        "@research-assistant/workbench-preview > @tiptap/core",
        "@research-assistant/workbench-preview > @tiptap/pm/changeset",
        "@research-assistant/workbench-preview > @tiptap/pm/history",
        "@research-assistant/workbench-preview > @tiptap/pm/model",
        "@research-assistant/workbench-preview > @tiptap/pm/state",
        "@research-assistant/workbench-preview > @tiptap/pm/transform",
        "@research-assistant/workbench-preview > @tiptap/pm/view",
      ],
      exclude: ["@research-assistant/workbench-preview", "@research-assistant/workbench-sdk",
        ...Object.keys(own.dependencies ?? {}).filter((name: string) => name.endsWith("-preview"))],
    },
    ssr: {noExternal: [/^@research-assistant\//u]},
    resolve: {dedupe: [...SHARED_WITH_HOST],
      alias: {...dependencyAliases,
        "decode-named-character-reference": dependency("decode-named-character-reference"),
        "hast-util-from-html-isomorphic": dependency("hast-util-from-html-isomorphic"),
        "node-fetch": path.join(host, "modules/apps/web/src/shims/citationFetch.js"),
        "sync-fetch": path.join(host, "modules/apps/web/src/shims/citationSyncFetch.js")}},
    // The usual port is a preference: while another preview holds it, this one
    // takes the next free port and says so. A port asked for on the command
    // line is held strictly.
    server: {port: DEFAULT_PREVIEW_PORT, strictPort: portRequested(), fs: {allow: [root, host, await fs.realpath(path.join(host, "public")), ...hostDependencies(host)]}},
  };
}
