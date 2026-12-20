import {
  assertPluginCompatibility, decodePluginManifest, hasPluginFrontend,
} from "@research-assistant/workbench-sdk";
import type {
  BuiltinCapabilityContract, RuntimeFrontendPluginManifest, RuntimePluginManifest,
} from "@research-assistant/workbench-sdk";
import {resolveBuiltinPlugins} from "@research-assistant/workbench-sdk/composition";
import type {
  BuiltinCapabilityBinding, BuiltinCompositionDiagnostic,
} from "@research-assistant/workbench-sdk/composition";
import type {RuntimePluginModule} from "@research-assistant/workbench-sdk/activation";

export interface RuntimePluginDiscoveryGateway {
  discover(): Promise<unknown>;
}

export interface LoadedRuntimePlugin {
  /** Production discovery supplies the verified content key directly. */
  readonly packageKey?: string;
  readonly manifest: RuntimeFrontendPluginManifest;
  readonly module: RuntimePluginModule;
  readonly entryUrl: string;
  readonly styles: readonly string[];
}

export interface RuntimePluginLoadFailure {
  readonly pluginId: string;
  readonly packageKey?: string;
  readonly error: Error;
}

export interface DeferredRuntimePlugin {
  readonly packageKey: string;
  readonly manifest: RuntimeFrontendPluginManifest;
  readonly entryUrl: string;
  readonly styles: readonly string[];
  readonly activationEvents: readonly string[];
}

export interface RuntimePluginLoadResult {
  /** Dependency order, independent from the discovery/catalog order. */
  readonly plugins: readonly LoadedRuntimePlugin[];
  /** Lazy frontend packages resolved during discovery whose JS/CSS have not
   * yet been imported. Activated on demand via `loader.loadPlugin(pluginId)`. */
  readonly deferred?: readonly DeferredRuntimePlugin[];
  readonly bindings: readonly BuiltinCapabilityBinding[];
  readonly unavailableOptional: readonly BuiltinCompositionDiagnostic[];
  /** Per-plugin failures isolated when `isolateFailures` is enabled. */
  readonly failures?: readonly RuntimePluginLoadFailure[];
}

export type RuntimePluginLoadErrorCode =
  | "plugin_discovery_failed" | "plugin_discovery_invalid"
  | "plugin_import_failed" | "plugin_module_invalid" | "plugin_dependency_failed";

export interface RuntimePluginLoadDiagnostic {
  readonly code: RuntimePluginLoadErrorCode;
  readonly pluginId: string;
  readonly packageKey?: string;
  readonly field?: string;
  readonly expected?: string;
  readonly actual?: string;
}

export class RuntimePluginLoadError extends Error {
  readonly code: RuntimePluginLoadErrorCode;
  constructor(readonly diagnostic: RuntimePluginLoadDiagnostic, options?: ErrorOptions) {
    super(`${diagnostic.code}: ${diagnostic.pluginId}${diagnostic.field ? ` / ${diagnostic.field}` : ""}`, options);
    this.name = "RuntimePluginLoadError";
    this.code = diagnostic.code;
  }
}

export interface ResolvedRuntimePluginPackage {
  readonly packageKey: string;
  readonly manifest: RuntimePluginManifest;
}

export interface RuntimePluginDiscoveryResolution {
  /** Includes native-only packages, in the existing resolver's dependency order. */
  readonly packages: readonly ResolvedRuntimePluginPackage[];
  readonly bindings: readonly BuiltinCapabilityBinding[];
  readonly unavailableOptional: readonly BuiltinCompositionDiagnostic[];
}

export interface RuntimePluginLoaderOptions {
  readonly gateway: RuntimePluginDiscoveryGateway;
  readonly coreCapabilities: readonly BuiltinCapabilityContract[];
  /** Tests may substitute this effect; production always imports the validated
   * same-origin package URL with the browser's standard ESM loader. */
  readonly importModule?: (entryUrl: string) => Promise<unknown>;
  /** Isolate per-plugin manifest, compatibility, dependency and import errors
   * so independent healthy plugins still load. */
  readonly isolateFailures?: boolean;
  /** Optional predicate selecting frontend packages whose module import should
   * be deferred until explicitly requested via `loadPlugin(pluginId)`.
   * Any deferred package required by an eager package is automatically promoted
   * to eager. */
  readonly isDeferred?: (
    pkg: ResolvedRuntimePluginPackage & {readonly manifest: RuntimeFrontendPluginManifest},
    allPackages: readonly ResolvedRuntimePluginPackage[],
  ) => boolean;
}

export interface RuntimePluginLoader {
  /** Rescans on each settled call. Concurrent calls share one scan/load.
   * Imports may evaluate top-level code; this method never calls activate,
   * mounts CSS, grants capabilities or rolls back earlier module evaluation. */
  load(): Promise<RuntimePluginLoadResult>;
  /** Loads a previously deferred plugin (together with any still-deferred
   * required dependencies) on demand without rescanning the full catalog. */
  loadPlugin?(pluginId: string): Promise<RuntimePluginLoadResult>;
}

function valueType(value: unknown): string {
  return value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
}

function discoveryInvalid(field: string, expected: string, actual: string): never {
  throw new RuntimePluginLoadError({code: "plugin_discovery_invalid", pluginId: "<discovery>", field, expected, actual});
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) discoveryInvalid(field, "object", valueType(value));
  return value as Record<string, unknown>;
}

function decodeDiscovery(value: unknown): readonly ResolvedRuntimePluginPackage[] {
  const envelope = record(value, "discovery");
  if (!Array.isArray(envelope.packages)) discoveryInvalid("packages", "array", valueType(envelope.packages));
  return envelope.packages.map((value: unknown, index: number) => {
    const field = `packages[${index}]`;
    const item = record(value, field);
    if (typeof item.packageKey !== "string" || !/^[a-f0-9]{64}$/u.test(item.packageKey)) {
      discoveryInvalid(`${field}.packageKey`, "64 lowercase hexadecimal characters", valueType(item.packageKey));
    }
    return {packageKey: item.packageKey, manifest: decodePluginManifest(item.manifest)};
  });
}

/** Pure discovery preflight shared by ESM loading and the native preview App
 * adapter. Resolving metadata neither imports code nor grants native execution. */
export function resolveRuntimePluginDiscovery(
  discovered: unknown, coreCapabilities: readonly BuiltinCapabilityContract[],
): RuntimePluginDiscoveryResolution {
  const packages = decodeDiscovery(discovered);
  for (const pkg of packages) assertPluginCompatibility(pkg.manifest);
  const composition = resolveBuiltinPlugins(
    packages.map(pkg => pkg.manifest), packages.map(pkg => pkg.manifest.id), coreCapabilities,
  );
  // Let the shared resolver retain duplicate ID diagnostics for identical
  // copied packages before rejecting a duplicate content key across other IDs.
  const keys = new Set<string>();
  for (const [index, pkg] of packages.entries()) {
    if (keys.has(pkg.packageKey)) discoveryInvalid(`packages[${index}].packageKey`, "unique package key", "duplicate");
    keys.add(pkg.packageKey);
  }
  const byManifest = new Map(packages.map(pkg => [pkg.manifest, pkg]));
  return {
    packages: composition.activationOrder.map(manifest => {
      const pkg = byManifest.get(manifest);
      if (!pkg) throw new Error("Resolved manifest is absent from its decoded package catalog");
      return pkg;
    }),
    bindings: composition.bindings, unavailableOptional: composition.unavailableOptional,
  };
}

interface IsolatedDiscoveryResolution extends RuntimePluginDiscoveryResolution {
  readonly failures: readonly RuntimePluginLoadFailure[];
}

function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

function diagnosticPluginId(cause: unknown): string | undefined {
  if (!cause || typeof cause !== "object" || !("diagnostic" in cause)) return undefined;
  const diagnostic = (cause as {diagnostic?: unknown}).diagnostic;
  if (!diagnostic || typeof diagnostic !== "object" || !("pluginId" in diagnostic)) return undefined;
  const pluginId = (diagnostic as {pluginId?: unknown}).pluginId;
  return typeof pluginId === "string" && pluginId.length > 0 ? pluginId : undefined;
}

function resolveRuntimePluginDiscoveryIsolated(
  discovered: unknown, coreCapabilities: readonly BuiltinCapabilityContract[],
): IsolatedDiscoveryResolution {
  const envelope = record(discovered, "discovery");
  if (!Array.isArray(envelope.packages)) discoveryInvalid("packages", "array", valueType(envelope.packages));
  const failures: RuntimePluginLoadFailure[] = [];
  const valid: ResolvedRuntimePluginPackage[] = [];
  const seenKeys = new Set<string>();
  const idCounts = new Map<string, number>();

  for (const [index, rawItem] of envelope.packages.entries()) {
    const field = `packages[${index}]`;
    let item: Record<string, unknown>;
    try { item = record(rawItem, field); }
    catch (cause) { failures.push({pluginId: field, error: asError(cause)}); continue; }
    const rawKey = typeof item.packageKey === "string" ? item.packageKey : undefined;
    const rawId = item.manifest && typeof item.manifest === "object" && !Array.isArray(item.manifest)
      && typeof (item.manifest as {id?: unknown}).id === "string" ? (item.manifest as {id: string}).id : rawKey ?? field;
    if (typeof item.packageKey !== "string" || !/^[a-f0-9]{64}$/u.test(item.packageKey)) {
      failures.push({pluginId: rawId, error: new RuntimePluginLoadError({
        code: "plugin_discovery_invalid", pluginId: rawId, field: `${field}.packageKey`,
        expected: "64 lowercase hexadecimal characters", actual: valueType(item.packageKey),
      })});
      continue;
    }
    try {
      const manifest = decodePluginManifest(item.manifest);
      assertPluginCompatibility(manifest);
      if (seenKeys.has(item.packageKey)) {
        failures.push({pluginId: manifest.id, packageKey: item.packageKey, error: new RuntimePluginLoadError({
          code: "plugin_discovery_invalid", pluginId: manifest.id, packageKey: item.packageKey,
          field: `${field}.packageKey`, expected: "unique package key", actual: "duplicate",
        })});
        continue;
      }
      seenKeys.add(item.packageKey);
      idCounts.set(manifest.id, (idCounts.get(manifest.id) ?? 0) + 1);
      valid.push({packageKey: item.packageKey, manifest});
    } catch (cause) {
      failures.push({pluginId: diagnosticPluginId(cause) ?? rawId, packageKey: item.packageKey, error: asError(cause)});
    }
  }

  // Isolate duplicate IDs without rejecting unrelated healthy plugins.
  let remaining = valid.filter(pkg => {
    if ((idCounts.get(pkg.manifest.id) ?? 0) <= 1) return true;
    failures.push({pluginId: pkg.manifest.id, packageKey: pkg.packageKey, error: new RuntimePluginLoadError({
      code: "plugin_discovery_invalid", pluginId: pkg.manifest.id, packageKey: pkg.packageKey,
      field: "id", expected: "unique plugin id", actual: "duplicate",
    })});
    return false;
  });

  // Iteratively prune any plugin that fails composition (missing/incompatible
  // required dependency, cycle, or capability conflict) so healthy independent
  // plugins still resolve cleanly. Each failed pass removes exactly one plugin.
  const resolved = (packages: readonly ResolvedRuntimePluginPackage[]): IsolatedDiscoveryResolution => {
    const composition = resolveBuiltinPlugins(
      packages.map(pkg => pkg.manifest), packages.map(pkg => pkg.manifest.id), coreCapabilities,
    );
    const byManifest = new Map(packages.map(pkg => [pkg.manifest, pkg]));
    return {
      packages: composition.activationOrder.map(manifest => {
        const pkg = byManifest.get(manifest);
        if (!pkg) throw new Error("Resolved manifest is absent from its decoded package catalog");
        return pkg;
      }),
      bindings: composition.bindings,
      unavailableOptional: composition.unavailableOptional,
      failures,
    };
  };
  const maxPasses = remaining.length;
  for (let pass = 0; pass <= maxPasses; pass++) {
    try {return resolved(remaining);}
    catch (cause) {
      const offendingId = diagnosticPluginId(cause);
      const offending = remaining.find(pkg => pkg.manifest.id === offendingId);
      // An unattributable composition failure leaves no safe plugin to keep.
      if (!offending) {
        for (const pkg of remaining) failures.push({pluginId: pkg.manifest.id, packageKey: pkg.packageKey, error: asError(cause)});
        return resolved([]);
      }
      failures.push({pluginId: offending.manifest.id, packageKey: offending.packageKey, error: asError(cause)});
      remaining = remaining.filter(pkg => pkg !== offending);
    }
  }
  throw new Error("Plugin composition pruning did not converge");
}

function requiredProvidersOf(
  manifest: RuntimePluginManifest, bindings: readonly BuiltinCapabilityBinding[],
): readonly string[] {
  const required = new Set<string>(manifest.dependencies.required.map(dep => dep.id));
  for (const binding of bindings) {
    if (binding.pluginId !== manifest.id || binding.provider === "core" || binding.provider === manifest.id) continue;
    const optional = manifest.consumes.optional.some(req => req.id === binding.capabilityId
      && (req.provider === undefined || req.provider === binding.provider));
    if (!optional) required.add(binding.provider);
  }
  return [...required];
}

function resourceUrl(pkg: ResolvedRuntimePluginPackage, path: string): string {
  // The renderer document and plugin modules share one origin. The main
  // process routes this controlled path to Core's authenticated package
  // snapshot handler; bundled /sdk/v1 imports stay same-origin as well.
  return `ra-workbench://app/plugins/${pkg.packageKey}/${path}`;
}

function decodeModule(value: unknown, pkg: ResolvedRuntimePluginPackage): RuntimePluginModule {
  const diagnostic = {code: "plugin_module_invalid", pluginId: pkg.manifest.id, packageKey: pkg.packageKey} as const;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RuntimePluginLoadError({...diagnostic, field: "module", expected: "module namespace", actual: valueType(value)});
  }
  const module = value as Record<string, unknown>;
  for (const name of ["activate", "deactivate"] as const) {
    if (name === "deactivate" && module[name] === undefined) continue;
    if (typeof module[name] !== "function") {
      throw new RuntimePluginLoadError({...diagnostic, field: name, expected: "function", actual: valueType(module[name])});
    }
  }
  return module as unknown as RuntimePluginModule;
}

async function importRuntimeModule(entryUrl: string): Promise<unknown> {
  return import(/* @vite-ignore */ entryUrl);
}

/** Instance-owned cache is bounded to the latest valid catalog's entry URLs.
 * Content-addressed package keys identify immutable resources; absent entries
 * are evicted on the next valid scan, failures are evicted immediately, and
 * dropping the loader drops its records (browser ESM evaluation is not undone). */
export function createRuntimePluginLoader(options: RuntimePluginLoaderOptions): RuntimePluginLoader {
  const importModule = options.importModule ?? importRuntimeModule;
  const modules = new Map<string, Promise<RuntimePluginModule>>();
  let pending: Promise<RuntimePluginLoadResult> | undefined;
  let latestState: {
    readonly frontendPackages: readonly (ResolvedRuntimePluginPackage & {readonly manifest: RuntimeFrontendPluginManifest})[];
    readonly bindings: readonly BuiltinCapabilityBinding[];
    readonly unavailableOptional: readonly BuiltinCompositionDiagnostic[];
    readonly loadedById: Map<string, LoadedRuntimePlugin>;
    readonly failedErrors: Map<string, Error>;
    readonly isolate: boolean;
  } | undefined;
  const inFlightDeferred = new Map<string, Promise<RuntimePluginLoadResult>>();

  const importPackagesInWaves = async (
    targetPackages: readonly (ResolvedRuntimePluginPackage & {readonly manifest: RuntimeFrontendPluginManifest})[],
    bindings: readonly BuiltinCapabilityBinding[],
    isolate: boolean,
    loadedById: Map<string, LoadedRuntimePlugin>,
    failedErrors: Map<string, Error>,
    failures: RuntimePluginLoadFailure[],
  ): Promise<LoadedRuntimePlugin[]> => {
    const targetIds = new Set(targetPackages.map(pkg => pkg.manifest.id));
    const providersByPlugin = new Map<string, readonly string[]>();
    for (const pkg of targetPackages) {
      const deps = new Set<string>();
      for (const dep of pkg.manifest.dependencies.required) if (targetIds.has(dep.id)) deps.add(dep.id);
      for (const dep of pkg.manifest.dependencies.optional) if (targetIds.has(dep.id)) deps.add(dep.id);
      for (const binding of bindings) {
        if (binding.pluginId === pkg.manifest.id && binding.provider !== "core" && binding.provider !== pkg.manifest.id && targetIds.has(binding.provider)) {
          deps.add(binding.provider);
        }
      }
      providersByPlugin.set(pkg.manifest.id, [...deps]);
    }
    const waveDepth = new Map<string, number>();
    const depthOf = (id: string): number => {
      const cached = waveDepth.get(id);
      if (cached !== undefined) return cached;
      const deps = providersByPlugin.get(id) ?? [];
      const depth = deps.length === 0 ? 0 : Math.max(...deps.map(depthOf)) + 1;
      waveDepth.set(id, depth);
      return depth;
    };
    const waves: (ResolvedRuntimePluginPackage & {readonly manifest: RuntimeFrontendPluginManifest})[][] = [];
    for (const pkg of targetPackages) {
      const depth = depthOf(pkg.manifest.id);
      const bucket = waves[depth] ?? (waves[depth] = []);
      bucket.push(pkg);
    }
    const newlyLoaded: LoadedRuntimePlugin[] = [];
    for (const wave of waves) {
      const toImport: {readonly pkg: ResolvedRuntimePluginPackage & {readonly manifest: RuntimeFrontendPluginManifest}; readonly entryUrl: string; readonly promise: Promise<RuntimePluginModule>}[] = [];
      for (const pkg of wave) {
        const {manifest} = pkg;
        if (loadedById.has(manifest.id)) continue;
        if (isolate) {
          const failedDependency = requiredProvidersOf(manifest, bindings).find(depId => failedErrors.has(depId));
          if (failedDependency !== undefined) {
            const error = new RuntimePluginLoadError({
              code: "plugin_dependency_failed", pluginId: manifest.id, packageKey: pkg.packageKey, field: failedDependency,
            }, {cause: failedErrors.get(failedDependency)});
            failedErrors.set(manifest.id, error);
            failures.push({pluginId: manifest.id, packageKey: pkg.packageKey, error});
            continue;
          }
        }
        const entryUrl = resourceUrl(pkg, manifest.entry);
        let loaded = modules.get(entryUrl);
        if (!loaded) {
          loaded = (async () => {
            let value: unknown;
            try { value = await importModule(entryUrl); }
            catch (cause) {
              throw new RuntimePluginLoadError({code: "plugin_import_failed", pluginId: manifest.id, packageKey: pkg.packageKey}, {cause});
            }
            return decodeModule(value, pkg);
          })();
          modules.set(entryUrl, loaded);
        }
        toImport.push({pkg, entryUrl, promise: loaded});
      }
      const settled = await Promise.allSettled(toImport.map(item => item.promise));
      let firstStrictError: unknown;
      for (const [index, outcome] of settled.entries()) {
        const {pkg, entryUrl} = toImport[index]!;
        if (outcome.status === "fulfilled") {
          const loadedPlugin: LoadedRuntimePlugin = {
            packageKey: pkg.packageKey, manifest: pkg.manifest, module: outcome.value, entryUrl,
            styles: pkg.manifest.styles.map(path => resourceUrl(pkg, path)),
          };
          loadedById.set(pkg.manifest.id, loadedPlugin);
          newlyLoaded.push(loadedPlugin);
        } else {
          modules.delete(entryUrl);
          if (!isolate) {
            if (firstStrictError === undefined) firstStrictError = outcome.reason;
            continue;
          }
          const normalized = asError(outcome.reason);
          failedErrors.set(pkg.manifest.id, normalized);
          failures.push({pluginId: pkg.manifest.id, packageKey: pkg.packageKey, error: normalized});
        }
      }
      if (!isolate && firstStrictError !== undefined) throw firstStrictError;
    }
    return newlyLoaded;
  };

  const scan = async (): Promise<RuntimePluginLoadResult> => {
    let discovered: unknown;
    try { discovered = await options.gateway.discover(); }
    catch (cause) {
      throw new RuntimePluginLoadError({code: "plugin_discovery_failed", pluginId: "<discovery>"}, {cause});
    }
    const isolate = options.isolateFailures === true;
    const isolated = isolate ? resolveRuntimePluginDiscoveryIsolated(discovered, options.coreCapabilities) : undefined;
    const resolution: RuntimePluginDiscoveryResolution = isolated ?? resolveRuntimePluginDiscovery(discovered, options.coreCapabilities);
    const failures: RuntimePluginLoadFailure[] = isolated ? [...isolated.failures] : [];
    const failedErrors = new Map<string, Error>();
    for (const failure of failures) failedErrors.set(failure.pluginId, failure.error);
    // In strict mode, the complete catalog must pass before the first executable import.
    const activeUrls = new Set(resolution.packages.flatMap(pkg =>
      hasPluginFrontend(pkg.manifest) ? [resourceUrl(pkg, pkg.manifest.entry)] : []));
    for (const url of modules.keys()) if (!activeUrls.has(url)) modules.delete(url);
    const frontendPackages = resolution.packages.filter(
      (pkg): pkg is ResolvedRuntimePluginPackage & {readonly manifest: RuntimeFrontendPluginManifest} => hasPluginFrontend(pkg.manifest),
    );
    const deferredIds = new Set<string>();
    if (options.isDeferred) {
      for (const pkg of frontendPackages) {
        if (options.isDeferred(pkg, resolution.packages)) deferredIds.add(pkg.manifest.id);
      }
      // Promote any deferred package that an eager package strictly requires.
      let promoted = true;
      while (promoted) {
        promoted = false;
        for (const pkg of frontendPackages) {
          if (deferredIds.has(pkg.manifest.id)) continue;
          for (const depId of requiredProvidersOf(pkg.manifest, resolution.bindings)) {
            if (deferredIds.delete(depId)) promoted = true;
          }
        }
      }
    }
    const eagerPackages = frontendPackages.filter(pkg => !deferredIds.has(pkg.manifest.id));
    const deferredPackages = frontendPackages.filter(pkg => deferredIds.has(pkg.manifest.id));
    const loadedById = new Map<string, LoadedRuntimePlugin>();
    await importPackagesInWaves(eagerPackages, resolution.bindings, isolate, loadedById, failedErrors, failures);
    latestState = {
      frontendPackages,
      bindings: resolution.bindings,
      unavailableOptional: resolution.unavailableOptional,
      loadedById,
      failedErrors,
      isolate,
    };
    const plugins: LoadedRuntimePlugin[] = [];
    for (const pkg of eagerPackages) {
      const loaded = loadedById.get(pkg.manifest.id);
      if (loaded) plugins.push(loaded);
    }
    const deferred: DeferredRuntimePlugin[] = deferredPackages.map(pkg => ({
      packageKey: pkg.packageKey,
      manifest: pkg.manifest,
      entryUrl: resourceUrl(pkg, pkg.manifest.entry),
      styles: pkg.manifest.styles.map(path => resourceUrl(pkg, path)),
      activationEvents: pkg.manifest.activationEvents ?? [],
    }));
    const availableIds = new Set([...plugins.map(plugin => plugin.manifest.id), ...deferred.map(plugin => plugin.manifest.id)]);
    const bindings = isolate ? resolution.bindings.filter(binding => availableIds.has(binding.pluginId)
      && (binding.provider === "core" || availableIds.has(binding.provider))) : resolution.bindings;
    return {
      plugins,
      ...(deferred.length > 0 ? {deferred} : {}),
      bindings,
      unavailableOptional: resolution.unavailableOptional,
      ...(failures.length > 0 ? {failures} : {}),
    };
  };

  const loadPlugin = async (pluginId: string): Promise<RuntimePluginLoadResult> => {
    const existing = inFlightDeferred.get(pluginId);
    if (existing) return existing;
    const operation = (async (): Promise<RuntimePluginLoadResult> => {
      if (pending) await pending.catch(() => undefined);
      const state = latestState;
      if (!state) return {plugins: [], bindings: [], unavailableOptional: []};
      const byId = new Map(state.frontendPackages.map(pkg => [pkg.manifest.id, pkg]));
      const target = byId.get(pluginId);
      if (!target) {
        return {plugins: [], bindings: state.bindings, unavailableOptional: state.unavailableOptional};
      }
      // Gather the full required dependency closure so retries after a failed
      // activation or import can replay both cached modules and failed imports.
      const closureIds = new Set<string>();
      const collectClosure = (id: string): void => {
        if (closureIds.has(id)) return;
        const pkg = byId.get(id);
        if (!pkg) return;
        closureIds.add(id);
        for (const depId of requiredProvidersOf(pkg.manifest, state.bindings)) collectClosure(depId);
      };
      collectClosure(pluginId);
      const toLoad: (ResolvedRuntimePluginPackage & {readonly manifest: RuntimeFrontendPluginManifest})[] = [];
      for (const pkg of state.frontendPackages) {
        const id = pkg.manifest.id;
        if (!closureIds.has(id) || state.loadedById.has(id)) continue;
        state.failedErrors.delete(id);
        toLoad.push(pkg);
      }
      const failures: RuntimePluginLoadFailure[] = [];
      if (toLoad.length > 0) {
        await importPackagesInWaves(toLoad, state.bindings, state.isolate, state.loadedById, state.failedErrors, failures);
      }
      const plugins = state.frontendPackages
        .filter(pkg => closureIds.has(pkg.manifest.id))
        .map(pkg => state.loadedById.get(pkg.manifest.id))
        .filter((plugin): plugin is LoadedRuntimePlugin => plugin !== undefined);
      const loadedIds = new Set(state.loadedById.keys());
      const bindings = state.isolate
        ? state.bindings.filter(binding => loadedIds.has(binding.pluginId) && (binding.provider === "core" || loadedIds.has(binding.provider)))
        : state.bindings;
      return {
        plugins,
        bindings,
        unavailableOptional: state.unavailableOptional,
        ...(failures.length > 0 ? {failures} : {}),
      };
    })().finally(() => { inFlightDeferred.delete(pluginId); });
    inFlightDeferred.set(pluginId, operation);
    return operation;
  };

  return {
    load() {
      pending ??= scan().finally(() => { pending = undefined; });
      return pending;
    },
    loadPlugin,
  };
}
