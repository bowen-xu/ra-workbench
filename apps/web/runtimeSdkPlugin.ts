import type {Plugin} from "vite";
import {createHash} from "node:crypto";
import {lstatSync, readdirSync, readFileSync, realpathSync} from "node:fs";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";

const require = createRequire(import.meta.url);
const repository = fileURLToPath(new URL("../../", import.meta.url));
const prefix = "virtual:workbench-runtime-sdk/";
const sdkDirectory = fileURLToPath(new URL("../../.dependencies/sdk", import.meta.url));
const installedSdkScopeDirectory = fileURLToPath(new URL("./node_modules/@research-assistant", import.meta.url));
const surfacePath = path.join(sdkDirectory, "tooling/runtime-sdk-surface.json");

interface SurfaceEntry {
  readonly name: string;
  readonly source: string;
  readonly exports: readonly string[];
}

interface Facade {
  readonly name: string;
  readonly source: string;
  readonly exports: readonly string[];
}

function loadSurfaceFacades(): readonly Facade[] {
  const raw = JSON.parse(readFileSync(surfacePath, "utf8")) as {
    readonly formatVersion?: unknown;
    readonly facades?: readonly SurfaceEntry[];
  };
  if (raw.formatVersion !== 1 || !Array.isArray(raw.facades)) {
    throw new Error("runtime_sdk_surface_invalid: expected formatVersion 1 and facades array");
  }
  return raw.facades.map(entry => ({
    name: entry.name,
    source: entry.source.startsWith("core/")
      ? fileURLToPath(new URL("./src/" + entry.source + ".ts", import.meta.url))
      : entry.source,
    exports: entry.exports,
  }));
}

/** Single source of truth distributed with `@research-assistant/sdk-build-tools`.
 * Plugin archive builds validate every `/sdk/v1/*.js` import against this exact
 * surface, and the Workbench host emits the same explicit export lists so
 * third-party packages retain full tree-shaking and single-instance identity. */
const facades: readonly Facade[] = loadSurfaceFacades();

const facadeModule = (facade: Facade): string =>
  `export {${facade.exports.join(",")}} from ${JSON.stringify(facade.source)};`;

// The actual C00 classes retain these existing public-package modules.
// Observe their emitted identity with the original owner/chunk guard; this
// creates no session, authority, storage or runtime registry.
const sharedIdentityModules = new Set([
  "packages/core/src/hbs/session.ts", "packages/core/src/hbs/document.ts", "packages/core/src/hbs/adapters.ts",
  "packages/data/src/agent/conversationController.ts", "packages/data/src/agent/reviewedSubmissionController.ts", "packages/data/src/agent/reviewedSubmissionOwner.ts",
  "packages/data/src/hbs/documentPort.ts", "packages/data/src/hbs/documentPreservationPort.ts",
  "packages/core/src/agent/promptTemplate.ts",
].map(source => path.join(path.dirname(require.resolve("@research-assistant/" + source.split("/")[1])), source.slice(source.indexOf("/src/") + 5).replace(/\.ts$/u, ".js"))));

function hashInstalledSdkPackageFiles(
  hash: ReturnType<typeof createHash>,
  directory: string,
  prefixPath: string,
): void {
  let entries;
  try {
    entries = readdirSync(directory, {withFileTypes: true}).sort((left, right) => left.name.localeCompare(right.name, "en"));
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const fullPath = path.join(directory, entry.name);
    const relativePath = prefixPath ? `${prefixPath}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      hashInstalledSdkPackageFiles(hash, fullPath, relativePath);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name !== "package.json" && !/\.(?:m?js|cjs)$/u.test(entry.name)) continue;
    try {
      hash.update("installed:");
      hash.update(relativePath);
      hash.update("\0");
      hash.update(readFileSync(fullPath));
      hash.update("\0");
    } catch {
      // Skip unreadable entries so partial installs never abort dev server startup.
    }
  }
}

function hashInstalledSdkScope(hash: ReturnType<typeof createHash>, scopeDirectory: string): void {
  let entries;
  try {
    entries = readdirSync(scopeDirectory).sort((left, right) => left.localeCompare(right, "en"));
  } catch {
    return;
  }
  const nodeModulesSegment = `${path.sep}node_modules${path.sep}`;
  for (const name of entries) {
    if (name.startsWith(".")) continue;
    const entryPath = path.join(scopeDirectory, name);
    try {
      const stat = lstatSync(entryPath);
      const targetPath = stat.isSymbolicLink() ? realpathSync(entryPath) : entryPath;
      // Only include installed packages inside node_modules (skipping live workspace links).
      if (stat.isSymbolicLink() && !targetPath.includes(nodeModulesSegment)) continue;
      hashInstalledSdkPackageFiles(hash, targetPath, name);
    } catch {
      // Ignore broken or missing package entries.
    }
  }
}

export function computeSdkDepsFingerprint(
  directory = sdkDirectory,
  installedScope: string | undefined = directory === sdkDirectory ? installedSdkScopeDirectory : undefined,
): string {
  const hash = createHash("sha256");
  for (const relativePath of ["sdk-artifacts.json", "tooling/runtime-sdk-surface.json"]) {
    const filePath = path.join(directory, relativePath);
    try {
      hash.update(relativePath);
      hash.update("\0");
      hash.update(readFileSync(filePath));
      hash.update("\0");
    } catch {
      // Missing local SDK manifest falls back to a stable digest without failing startup.
    }
  }
  if (installedScope !== undefined) {
    hashInstalledSdkScope(hash, installedScope);
  }
  return hash.digest("hex").slice(0, 12);
}

/** Local SDK tarballs keep version 0.1.0 across `pnpm sdk:sync`, so Vite's
 * lockfile/config dep hash would stay identical even after SDK exports change.
 * Folding the synced SDK artifact manifest, runtime surface, and actual
 * installed `@research-assistant/*` package bytes into a zero-hook plugin name
 * forces Vite's `getConfigHash` to invalidate stale server pre-bundles and
 * rotate `?v=` browser cache-busters automatically. */
export function sdkDepsFingerprintPlugin(
  directory = sdkDirectory,
  installedScope?: string,
): Plugin {
  return {name: `workbench-sdk-deps-fingerprint:${computeSdkDepsFingerprint(directory, installedScope)}`};
}

/** The static comparison product consumes the same SDK values from the same
 * Core modules. Derive this binding from the runtime facade table, rather than
 * maintaining another export map or evaluating declaration-only SDK modules. */
export function workbenchSdkSourcePlugin(): Plugin {
  const sourcePrefix = "virtual:workbench-source-sdk/";
  const bindings = facades.filter(facade => facade.source.startsWith(path.join(repository, "apps/web/src/core/public") + path.sep));
  return {
    name: "workbench-sdk-source-bindings",
    enforce: "pre",
    api: {facades: bindings.map(facade => ({...facade, source: facade.source.replace(repository, "")}))},
    resolveId(id) {
      const facade = bindings.find(value => id === "@research-assistant/workbench-sdk/" + value.name);
      if (facade) return "\0" + sourcePrefix + facade.name;
    },
    load(id) {
      const facade = bindings.find(value => id === "\0" + sourcePrefix + value.name);
      if (facade) return facadeModule(facade);
    },
  };
}

/** Facades are entries in the Core build graph. Re-exporting the actual modules
 * here preserves their React/context/store identity across Core and plugins. */
export function runtimeSdkPlugin(enabled = process.env.RESEARCH_ASSISTANT_RUNTIME_PLUGINS,
  selection = process.env.RESEARCH_ASSISTANT_BUILTIN_PLUGINS): Plugin | undefined {
  if (enabled === undefined || enabled === "0") return;
  if (enabled !== "1") throw new Error("runtime_sdk_invalid_mode: expected 1 or 0");
  if (selection !== "none") throw new Error("runtime_sdk_requires_core_only: set RESEARCH_ASSISTANT_BUILTIN_PLUGINS=none");
  return {
    name: "workbench-runtime-sdk",
    api: {facades: facades.map(value => ({...value, source: value.source.replace(repository, "")}))},
    config(_config, environment) {
      if (environment.command !== "build") return;
      // Native ESM imports of SDK entries do not run Vite's dynamic CSS
      // preloader. Core HTML must load their original shared UI styles too.
      return {build: {cssCodeSplit: false, rolldownOptions: {
        input: {index: fileURLToPath(new URL("./index.html", import.meta.url)),
          ...Object.fromEntries(facades.map(value => ["sdk/v1/" + value.name, prefix + value.name]))},
        preserveEntrySignatures: "strict",
        output: {entryFileNames: chunk => chunk.name.startsWith("sdk/v1/") ? "[name].js" : "assets/[name]-[hash].js"},
      }}};
    },
    configResolved(config) {
      const output = path.resolve(config.root, config.build.outDir);
      if (output !== path.join(repository, "apps/web/dist")
        && !output.startsWith(path.join(repository, ".tmp") + path.sep)
        && !output.startsWith(path.join(repository, "artifacts") + path.sep))
        throw new Error("runtime_sdk_output_invalid: use the normal Web dist or a repository artifacts/.tmp output");
    },
    resolveId(id) {
      const served = facades.find(value => id === '/sdk/v1/' + value.name + '.js');
      if (served) return '\0' + prefix + served.name;
      if (id.startsWith(prefix) && facades.some(value => id === prefix + value.name)) return "\0" + id;
    },
    load(id) {
      const facade = facades.find(value => id === "\0" + prefix + value.name);
      if (facade) return facadeModule(facade);
    },
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter(value => value.type === "chunk");
      const modules = [...this.getModuleIds()].filter(id => !id.startsWith("\0")).sort();
      const forbidden = modules.filter(id => /\/(?:src\/plugins\/[^/]+\/|plugins\/[^/]+\/src\/)/u.test(id));
      if (forbidden.length) this.error("runtime_sdk_plugin_implementation_in_core:\n" + forbidden.join("\n"));
      const emitted = facades.map(facade => {
        const fileName = "sdk/v1/" + facade.name + ".js";
        const chunk = chunks.find(value => value.fileName === fileName);
        if (!chunk || facade.exports.some(name => !chunk.exports.includes(name))) this.error("runtime_sdk_missing_exports: " + fileName);
        return {name: facade.name, fileName, exports: chunk.exports, imports: chunk.imports};
      });
      const owners = modules.filter(id => sharedIdentityModules.has(id) || /\/src\/core\/(?:features\/notes\/NotesClient|runtime\/app(?:Runtime|Storage)|public\/hostPorts)\.tsx?$|\/node_modules\/react\/(?:index|cjs\/react\.production)\.js$/u.test(id))
        .map(id => ({module: id.replace(repository, ""), chunks: chunks.filter(chunk => id in chunk.modules).map(chunk => chunk.fileName)}));
      if (owners.some(owner => owner.chunks.length !== 1)) this.error("runtime_sdk_owner_identity_violation");
      this.emitFile({type: "asset", fileName: "runtime-sdk.json", source: JSON.stringify({
        version: 1, facadeBuild: "same-core-multi-entry", facades: emitted, owners,
        modules: modules.map(id => id.replace(repository, "")),
      }, null, 2)});
    },
  };
}
