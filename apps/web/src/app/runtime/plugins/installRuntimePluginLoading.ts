import type {
  LoadedRuntimePlugin, RuntimePluginLoader, RuntimePluginLoadFailure, RuntimePluginLoadResult,
} from "../../../core/runtime/plugins/loader";
import {RuntimePluginFailures} from "./runtimePluginLifecycle";

export interface RuntimePluginLoadingSummary {
  readonly plugins: readonly {
    readonly id: string;
    readonly version: string;
    readonly entryUrl: string;
    readonly styles: readonly string[];
  }[];
  readonly bindings: RuntimePluginLoadResult["bindings"];
  readonly unavailableOptional: RuntimePluginLoadResult["unavailableOptional"];
}

export interface RuntimePluginLoadingOptions {
  readonly loader: RuntimePluginLoader;
  /** Internal event requests report errors here. Direct load callers own their
   * rejection, so application startup can use its existing notification path. */
  readonly onError: (reason: unknown) => void;
  readonly onLoaded?: (result: RuntimePluginLoadResult) => void | Promise<void>;
  /** Incremental activation callback for previously deferred plugins loaded on demand. */
  readonly onDeferredLoaded?: (result: RuntimePluginLoadResult) => void | Promise<void>;
  /** App owns safe close/deactivation; this loader only releases its CSS after the receipt. */
  readonly onDeactivate?: (pluginId: string) => Promise<void>;
  /** A partially successful activation keeps only the exact active package's
   * ready styles. This is App ownership, not a plugin-callable capability. */
  readonly retainPluginStyles?: (entryUrl: string) => boolean;
  /** Isolate per-plugin stylesheet and loader failures so independent healthy
   * plugins still mount and activate. */
  readonly isolateFailures?: boolean;
  readonly target?: Window;
  readonly document?: Document;
}

export interface InstalledRuntimePluginLoading {
  load(): Promise<RuntimePluginLoadResult>;
  activatePlugin(pluginId: string): Promise<void>;
  deactivate(pluginId: string): Promise<void>;
  dispose(): void;
}

interface LoadingDiagnostic {
  readonly code: "plugin_stylesheet_failed" | "plugin_stylesheet_timeout" | "plugin_loading_disposed"
    | "plugin_deactivation_invalid" | "plugin_deactivation_unavailable"
    | "plugin_unknown_instance" | "plugin_deactivation_incomplete" | "plugin_dependency_failed";
  readonly pluginId?: string;
  readonly href?: string;
  /** A required provider that failed before this plugin could activate. */
  readonly dependencyId?: string;
  readonly timeoutMs?: number;
}

export class RuntimePluginLoadingError extends Error {
  readonly code: LoadingDiagnostic["code"];
  constructor(readonly diagnostic: LoadingDiagnostic, options?: ErrorOptions) {
    super(`${diagnostic.code}${diagnostic.pluginId ? `: ${diagnostic.pluginId}` : ""}`
      + (diagnostic.dependencyId ? `（依赖 ${diagnostic.dependencyId}）` : ""), options);
    this.name = "RuntimePluginLoadingError";
    this.code = diagnostic.code;
  }
}

interface OwnedStylesheet {
  readonly ready: Promise<void>;
  isReady(): boolean;
  dispose(): void;
}

// Packages are local protocol resources. A generous 30s bound prevents a lost
// native load/error event from holding application loading open indefinitely;
// timeout fails this scan and an explicit later scan may retry.
const STYLESHEET_TIMEOUT_MS = 30_000;
const LOAD_EVENT = "research-assistant:load-runtime-plugins";
const LOADED_EVENT = "research-assistant:runtime-plugins-loaded";
const DEACTIVATE_EVENT = "research-assistant:deactivate-runtime-plugin";
const DEACTIVATED_EVENT = "research-assistant:runtime-plugin-deactivated";

function disposedError(): RuntimePluginLoadingError {
  return new RuntimePluginLoadingError({code: "plugin_loading_disposed"});
}

function installStylesheet(document: Document, target: Window, pluginId: string, href: string): OwnedStylesheet {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.setAttribute("href", href);
  let cancel: (() => void) | undefined;
  let loadedSuccessfully = false;
  const ready = new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (reason?: unknown): void => {
      if (settled) return;
      settled = true;
      target.clearTimeout(timeout);
      link.removeEventListener("load", loaded);
      link.removeEventListener("error", failed);
      if (reason === undefined) { loadedSuccessfully = true; resolve(); } else reject(reason);
    };
    const loaded = (): void => finish();
    const failed = (cause: Event): void => finish(new RuntimePluginLoadingError({
      code: "plugin_stylesheet_failed", pluginId, href,
    }, {cause}));
    const timeout = target.setTimeout(() => finish(new RuntimePluginLoadingError({
      code: "plugin_stylesheet_timeout", pluginId, href, timeoutMs: STYLESHEET_TIMEOUT_MS,
    })), STYLESHEET_TIMEOUT_MS);
    cancel = () => finish(disposedError());
    link.addEventListener("load", loaded);
    link.addEventListener("error", failed);
    try { document.head.append(link); }
    catch (cause) {
      finish(new RuntimePluginLoadingError({code: "plugin_stylesheet_failed", pluginId, href}, {cause}));
    }
  });
  return {ready, isReady: () => loadedSuccessfully, dispose() { cancel?.(); link.remove(); }};
}

function summarize(result: RuntimePluginLoadResult): RuntimePluginLoadingSummary {
  return {
    plugins: result.plugins.map(({manifest, entryUrl, styles}) => ({
      id: manifest.id, version: manifest.version, entryUrl, styles: [...styles],
    })),
    bindings: result.bindings.map(binding => ({...binding})),
    unavailableOptional: result.unavailableOptional.map(diagnostic => ({
      ...diagnostic, ...(diagnostic.cycle ? {cycle: [...diagnostic.cycle]} : {}),
    })),
  };
}

/** App owns these listeners and stylesheet links until dispose. Ready links
 * survive failed rescans. Safe deactivation stays with App; only its fulfilled
 * receipt and exact retained-entry check permit removing this owner's CSS.
 * Page disposal remains synchronous presentation cleanup, not a safe-stop receipt. */
export function installRuntimePluginLoading(options: RuntimePluginLoadingOptions): InstalledRuntimePluginLoading {
  const target = options.target ?? window;
  const document = options.document ?? target.document;
  const styles = new Map<string, OwnedStylesheet>();
  const owners = new Map<string, {readonly pluginId: string; readonly hrefs: readonly string[]}>();
  const inFlightDeferredStyles = new Map<string, number>();
  const stopping = new Map<string, Promise<void>>();
  const activating = new Map<string, Promise<void>>();
  const reportedStopFailures = new WeakSet<Promise<void>>();
  let disposed = false;
  let activeLoads = 0;
  let pending: Promise<RuntimePluginLoadResult> | undefined;
  let generation = 0;
  let pendingGeneration = 0;
  let mutation: Promise<unknown> | undefined;
  let reportedEventFailure: Promise<RuntimePluginLoadResult> | undefined;

  // Only this installed loader's load/stop mutations share a tail. Starting a
  // first load remains immediate; a later scan cannot race CSS release.
  const mutate = <T>(run: () => Promise<T>): Promise<T> => {
    const operation = mutation ? mutation.then(run, run) : run();
    mutation = operation;
    const clear = (): void => { if (mutation === operation) mutation = undefined; };
    void operation.then(clear, clear);
    return operation;
  };
  const performLoad = async (): Promise<RuntimePluginLoadResult> => {
    if (disposed) throw disposedError();
    activeLoads += 1;
    const added = new Map<string, OwnedStylesheet>();
    const addedOwners = new Map<string, Set<string>>();
    let attempted: RuntimePluginLoadResult["plugins"] = [];
    const isolate = options.isolateFailures === true;
    // Every plugin this scan dropped: at discovery, import, stylesheet or activation.
    const isolatedFailures = new Map<string, RuntimePluginLoadFailure>();
    try {
      const loaded = await options.loader.load();
      if (disposed) throw disposedError();
      for (const failure of loaded.failures ?? []) isolatedFailures.set(failure.pluginId, failure);
      let result: RuntimePluginLoadResult = loaded;
      let currentHrefs = new Set<string>();
      if (!isolate) {
        attempted = loaded.plugins;
        const ready: Promise<void>[] = [];
        for (const plugin of loaded.plugins) {
          for (const href of plugin.styles) {
            currentHrefs.add(href);
            let style = styles.get(href);
            if (!style) {
              style = installStylesheet(document, target, plugin.manifest.id, href);
              styles.set(href, style); added.set(href, style);
            }
            const owningEntries = addedOwners.get(href) ?? new Set<string>();
            owningEntries.add(plugin.entryUrl); addedOwners.set(href, owningEntries);
            ready.push(style.ready);
          }
        }
        await Promise.all(ready);
      } else {
        const failedIds = new Set<string>(isolatedFailures.keys());
        const styleErrors = new Map<string, Error>([...isolatedFailures].map(([id, failure]) => [id, failure.error]));
        const pluginPromises = loaded.plugins.map(async (plugin): Promise<{readonly plugin: LoadedRuntimePlugin; readonly error?: Error}> => {
          const perPlugin: Promise<void>[] = [];
          for (const href of plugin.styles) {
            let style = styles.get(href);
            if (!style) {
              style = installStylesheet(document, target, plugin.manifest.id, href);
              styles.set(href, style); added.set(href, style);
            }
            const owningEntries = addedOwners.get(href) ?? new Set<string>();
            owningEntries.add(plugin.entryUrl); addedOwners.set(href, owningEntries);
            perPlugin.push(style.ready);
          }
          const settled = await Promise.allSettled(perPlugin);
          const rejected = settled.find((item): item is PromiseRejectedResult => item.status === "rejected");
          if (rejected) return {plugin, error: rejected.reason instanceof Error ? rejected.reason : new Error(String(rejected.reason))};
          return {plugin};
        });
        const checked = await Promise.all(pluginPromises);
        if (disposed) throw disposedError();
        const runnable: LoadedRuntimePlugin[] = [];
        for (const entry of checked) {
          const id = entry.plugin.manifest.id;
          if (entry.error) {
            failedIds.add(id);
            styleErrors.set(id, entry.error);
            isolatedFailures.set(id, {pluginId: id, ...(entry.plugin.packageKey ? {packageKey: entry.plugin.packageKey} : {}), error: entry.error});
            continue;
          }
          const requiredDeps = new Set(entry.plugin.manifest.dependencies.required.map(dep => dep.id));
          for (const binding of loaded.bindings) {
            if (binding.pluginId !== id || binding.provider === "core" || binding.provider === id) continue;
            const optional = entry.plugin.manifest.consumes.optional.some(req => req.id === binding.capabilityId
              && (req.provider === undefined || req.provider === binding.provider));
            if (!optional) requiredDeps.add(binding.provider);
          }
          const blockedDep = [...requiredDeps].find(dep => failedIds.has(dep));
          if (blockedDep !== undefined) {
            const depError = new RuntimePluginLoadingError({code: "plugin_dependency_failed", pluginId: id, dependencyId: blockedDep},
              {cause: styleErrors.get(blockedDep)});
            failedIds.add(id);
            styleErrors.set(id, depError);
            isolatedFailures.set(id, {pluginId: id, ...(entry.plugin.packageKey ? {packageKey: entry.plugin.packageKey} : {}), error: depError});
            continue;
          }
          runnable.push(entry.plugin);
          for (const href of entry.plugin.styles) currentHrefs.add(href);
        }
        // Release stylesheets belonging solely to plugins dropped before activation.
        for (const [href, style] of added) {
          if (currentHrefs.has(href)) continue;
          if (styles.get(href) === style) styles.delete(href);
          style.dispose();
          added.delete(href);
        }
        const runnableIds = new Set(runnable.map(plugin => plugin.manifest.id));
        const runnableBindings = loaded.bindings.filter(binding => runnableIds.has(binding.pluginId)
          && (binding.provider === "core" || runnableIds.has(binding.provider)));
        result = {...loaded, plugins: runnable, bindings: runnableBindings,
          ...(isolatedFailures.size > 0 ? {failures: [...isolatedFailures.values()]} : {})};
        attempted = runnable;
      }
      try {
        await options.onLoaded?.(result);
      } catch (activationCause) {
        // Any other rejection, including a legacy aggregate, is a failed
        // replacement and takes the rollback path below.
        if (!isolate || !(activationCause instanceof RuntimePluginFailures)) throw activationCause;
        for (const failure of activationCause.failures) isolatedFailures.set(failure.pluginId, failure);
        // App retains active plugins and the ones still owning unresolved work.
        // A plugin that failed before owning work releases its CSS, so a later
        // scan may import and activate it again.
        const retained = new Set(result.plugins.filter(plugin => options.retainPluginStyles?.(plugin.entryUrl) === true)
          .map(plugin => plugin.manifest.id));
        result = {...result, plugins: result.plugins.filter(plugin => retained.has(plugin.manifest.id)),
          bindings: result.bindings.filter(binding => retained.has(binding.pluginId)
            && (binding.provider === "core" || retained.has(binding.provider))),
          failures: [...isolatedFailures.values()]};
        currentHrefs = new Set(result.plugins.flatMap(plugin => plugin.styles));
      }
      if (disposed) throw disposedError();
      // Commit only after the entire replacement is ready. Failed replacements
      // leave the prior catalog intact; removed/replaced packages cannot leave
      // old CSS active or grow this owner's cache across successful scans.
      // Previously activated deferred plugins (or any exact entry still
      // retained by App) survive a full rescan with their styles and ownership
      // intact, while deactivated/uninstalled/replaced packages are pruned.
      const nextOwners = new Map<string, {readonly pluginId: string; readonly hrefs: readonly string[]}>();
      for (const plugin of result.plugins) {
        nextOwners.set(plugin.entryUrl, {pluginId: plugin.manifest.id, hrefs: [...plugin.styles]});
      }
      const deferredEntryUrls = new Set((result.deferred ?? []).map(plugin => plugin.entryUrl));
      for (const [entryUrl, owner] of owners) {
        if (nextOwners.has(entryUrl)) continue;
        const retained = options.retainPluginStyles
          ? options.retainPluginStyles(entryUrl)
          : deferredEntryUrls.has(entryUrl);
        if (!retained) continue;
        nextOwners.set(entryUrl, owner);
        for (const href of owner.hrefs) currentHrefs.add(href);
      }
      for (const [href, style] of styles) {
        if (currentHrefs.has(href) || inFlightDeferredStyles.has(href)) continue;
        styles.delete(href); style.dispose();
      }
      owners.clear();
      for (const [entryUrl, owner] of nextOwners) owners.set(entryUrl, owner);
      const Event = document.defaultView?.CustomEvent ?? CustomEvent;
      target.dispatchEvent(new Event(LOADED_EVENT, {detail: summarize(result)}));
      // The healthy peers are mounted; each dropped plugin keeps its own report.
      for (const failure of isolatedFailures.values()) options.onError(failure.error);
      return result;
    } catch (reason) {
      // Previously successful styles stay. If one new plugin activated before
      // a later plugin failed, its live view also keeps that exact entry's ready
      // styles; an old instance cannot retain a replacement URL's new styles.
      for (const [href, style] of added) {
        if (!disposed && style.isReady()
          && [...(addedOwners.get(href) ?? [])].some(entry => options.retainPluginStyles?.(entry))) continue;
        if (styles.get(href) === style) styles.delete(href);
        style.dispose();
      }
      if (!disposed) for (const plugin of attempted) if (options.retainPluginStyles?.(plugin.entryUrl))
        owners.set(plugin.entryUrl, {pluginId: plugin.manifest.id, hrefs: [...plugin.styles]});
      throw reason;
    } finally {
      activeLoads -= 1;
    }
  };
  const load = (): Promise<RuntimePluginLoadResult> => {
    if (disposed) return Promise.reject(disposedError());
    if (pending && pendingGeneration === generation) return pending;
    const operation = mutate(performLoad).finally(() => { if (pending === operation) pending = undefined; });
    pending = operation; pendingGeneration = generation;
    return operation;
  };
  const deactivate = (pluginId: string): Promise<void> => {
    if (disposed) return Promise.reject(disposedError());
    if (typeof pluginId !== "string" || !/^[a-z][a-z0-9_-]*$/u.test(pluginId) || pluginId === "core")
      return Promise.reject(new RuntimePluginLoadingError({code: "plugin_deactivation_invalid"}));
    const existing = stopping.get(pluginId); if (existing) return existing;
    // A scan requested after stop must not join a pre-stop load and silently
    // miss reactivation. Same-generation scans still coalesce as before.
    generation += 1;
    const operation = mutate(async () => {
      // Reserve the operation before a callback can request the same stop again.
      await Promise.resolve();
      if (disposed) throw disposedError();
      if (![...owners.values()].some(owner => owner.pluginId === pluginId))
        throw new RuntimePluginLoadingError({code: "plugin_unknown_instance", pluginId});
      if (!options.onDeactivate || !options.retainPluginStyles)
        throw new RuntimePluginLoadingError({code: "plugin_deactivation_unavailable", pluginId});
      await options.onDeactivate(pluginId);
      if (disposed) throw disposedError();
      const retainedHrefs = new Set<string>();
      const prunedOwners: string[] = [];
      for (const [entryUrl, owner] of owners) {
        if (!options.retainPluginStyles(entryUrl)) {
          prunedOwners.push(entryUrl);
          continue;
        }
        if (owner.pluginId === pluginId)
          throw new RuntimePluginLoadingError({code: "plugin_deactivation_incomplete", pluginId});
        for (const href of owner.hrefs) retainedHrefs.add(href);
      }
      for (const entryUrl of prunedOwners) owners.delete(entryUrl);
      // A shared href remains while any exact entry still owns it. This also
      // releases dependents stopped by App without touching unrelated owners.
      for (const [href, style] of styles) if (!retainedHrefs.has(href) && !inFlightDeferredStyles.has(href)) {
        styles.delete(href); style.dispose();
      }
      const Event = document.defaultView?.CustomEvent ?? CustomEvent;
      target.dispatchEvent(new Event(DEACTIVATED_EVENT, {detail: {pluginId}}));
    });
    stopping.set(pluginId, operation);
    const clear = (): void => { if (stopping.get(pluginId) === operation) stopping.delete(pluginId); };
    void operation.then(clear, clear);
    return operation;
  };
  const requested = (event: Event): void => {
    const detail: unknown = "detail" in event ? event.detail : undefined;
    const callbacks = detail && typeof detail === "object" && !Array.isArray(detail)
      ? detail as Record<string, unknown> : {};
    const operation = load();
    const report = (reason: unknown): void => {
      if (disposed || reportedEventFailure === operation) return;
      reportedEventFailure = operation;
      options.onError(reason);
    };
    void operation.then(result => {
      if (!disposed && typeof callbacks.resolve === "function") callbacks.resolve(summarize(result));
    }, reason => {
      report(reason);
      if (typeof callbacks.reject === "function") callbacks.reject(reason);
    }).catch(report);
  };
  const stopRequested = (event: Event): void => {
    const detail: unknown = "detail" in event ? event.detail : undefined;
    const callbacks = detail && typeof detail === "object" && !Array.isArray(detail)
      ? detail as Record<string, unknown> : {};
    const pluginId = callbacks.pluginId;
    const operation = typeof pluginId === "string" ? deactivate(pluginId)
      : Promise.reject(new RuntimePluginLoadingError({code: "plugin_deactivation_invalid"}));
    const report = (reason: unknown): void => {
      if (disposed || reportedStopFailures.has(operation)) return;
      reportedStopFailures.add(operation); options.onError(reason);
    };
    void operation.then(() => {
      if (!disposed && typeof callbacks.resolve === "function") callbacks.resolve({pluginId});
    }, reason => {
      if (disposed) return;
      report(reason);
      if (typeof callbacks.reject === "function") callbacks.reject(reason);
    }).catch(report);
  };
  target.addEventListener(LOAD_EVENT, requested);
  target.addEventListener(DEACTIVATE_EVENT, stopRequested);
  const activatePlugin = (pluginId: string): Promise<void> => {
    if (disposed) return Promise.reject(disposedError());
    const inFlight = activating.get(pluginId);
    if (inFlight) return inFlight;
    const operation = (async () => {
      if (!options.loader.loadPlugin) return;
      const loaded = await options.loader.loadPlugin(pluginId);
      if (disposed) throw disposedError();
      const isolate = options.isolateFailures === true;
      const isolatedFailures = new Map<string, RuntimePluginLoadFailure>();
      for (const failure of loaded.failures ?? []) isolatedFailures.set(failure.pluginId, failure);
      const added = new Map<string, OwnedStylesheet>();
      const addedOwners = new Map<string, Set<string>>();
      const trackedHrefs = new Set<string>();
      const trackDeferredHref = (href: string): void => {
        if (trackedHrefs.has(href)) return;
        trackedHrefs.add(href);
        inFlightDeferredStyles.set(href, (inFlightDeferredStyles.get(href) ?? 0) + 1);
      };
      let runnable: readonly LoadedRuntimePlugin[] = loaded.plugins;
      try {
        if (loaded.plugins.length > 0) {
          if (!isolate) {
            const ready: Promise<void>[] = [];
            for (const plugin of loaded.plugins) {
              for (const href of plugin.styles) {
                trackDeferredHref(href);
                let style = styles.get(href);
                if (!style) {
                  style = installStylesheet(document, target, plugin.manifest.id, href);
                  styles.set(href, style); added.set(href, style);
                }
                const owningEntries = addedOwners.get(href) ?? new Set<string>();
                owningEntries.add(plugin.entryUrl); addedOwners.set(href, owningEntries);
                ready.push(style.ready);
              }
            }
            await Promise.all(ready);
          } else {
            const checked = await Promise.all(loaded.plugins.map(async plugin => {
              const perPlugin: Promise<void>[] = [];
              for (const href of plugin.styles) {
                trackDeferredHref(href);
                let style = styles.get(href);
                if (!style) {
                  style = installStylesheet(document, target, plugin.manifest.id, href);
                  styles.set(href, style); added.set(href, style);
                }
                const owningEntries = addedOwners.get(href) ?? new Set<string>();
                owningEntries.add(plugin.entryUrl); addedOwners.set(href, owningEntries);
                perPlugin.push(style.ready);
              }
              const settled = await Promise.allSettled(perPlugin);
              const rejected = settled.find((item): item is PromiseRejectedResult => item.status === "rejected");
              return rejected
                ? {plugin, error: rejected.reason instanceof Error ? rejected.reason : new Error(String(rejected.reason))}
                : {plugin};
            }));
            if (disposed) throw disposedError();
            const nextRunnable: LoadedRuntimePlugin[] = [];
            for (const item of checked) {
              if (item.error) {
                isolatedFailures.set(item.plugin.manifest.id, {
                  pluginId: item.plugin.manifest.id,
                  ...(item.plugin.packageKey ? {packageKey: item.plugin.packageKey} : {}),
                  error: item.error,
                });
              } else {
                nextRunnable.push(item.plugin);
              }
            }
            runnable = nextRunnable;
            const keptHrefs = new Set(runnable.flatMap(plugin => plugin.styles));
            for (const [href, style] of added) {
              if (keptHrefs.has(href)) continue;
              if (styles.get(href) === style) styles.delete(href);
              style.dispose();
              added.delete(href);
            }
          }
        }
        const incrementalResult: RuntimePluginLoadResult = {
          ...loaded,
          plugins: runnable,
          ...(isolatedFailures.size > 0 ? {failures: [...isolatedFailures.values()]} : {}),
        };
        try {
          if (options.onDeferredLoaded) await options.onDeferredLoaded(incrementalResult);
          else await options.onLoaded?.(incrementalResult);
        } catch (activationCause) {
          if (!isolate || !(activationCause instanceof RuntimePluginFailures)) throw activationCause;
          for (const failure of activationCause.failures) isolatedFailures.set(failure.pluginId, failure);
        }
        if (disposed) throw disposedError();
        for (const plugin of runnable) {
          if (!options.retainPluginStyles || options.retainPluginStyles(plugin.entryUrl)) {
            owners.set(plugin.entryUrl, {pluginId: plugin.manifest.id, hrefs: [...plugin.styles]});
          }
        }
        for (const [href, style] of added) {
          if (style.isReady() && [...(addedOwners.get(href) ?? [])].some(entry =>
            owners.has(entry) || options.retainPluginStyles?.(entry))) continue;
          if (styles.get(href) === style) styles.delete(href);
          style.dispose();
        }
        if (runnable.length > 0) {
          const Event = document.defaultView?.CustomEvent ?? CustomEvent;
          target.dispatchEvent(new Event(LOADED_EVENT, {detail: summarize(incrementalResult)}));
        }
        for (const failure of isolatedFailures.values()) options.onError(failure.error);
      } catch (reason) {
        for (const [href, style] of added) {
          if (!disposed && style.isReady()
            && [...(addedOwners.get(href) ?? [])].some(entry => options.retainPluginStyles?.(entry))) continue;
          if (styles.get(href) === style) styles.delete(href);
          style.dispose();
        }
        options.onError(reason);
      } finally {
        for (const href of trackedHrefs) {
          const remaining = (inFlightDeferredStyles.get(href) ?? 1) - 1;
          if (remaining <= 0) {
            inFlightDeferredStyles.delete(href);
            if (!disposed && activeLoads === 0 && styles.has(href)
              && ![...owners.values()].some(owner => owner.hrefs.includes(href))) {
              const orphan = styles.get(href);
              styles.delete(href);
              orphan?.dispose();
            }
          } else {
            inFlightDeferredStyles.set(href, remaining);
          }
        }
      }
    })().finally(() => { activating.delete(pluginId); });
    activating.set(pluginId, operation);
    return operation;
  };
  return {
    load,
    activatePlugin,
    deactivate,
    dispose() {
      if (disposed) return;
      disposed = true;
      target.removeEventListener(LOAD_EVENT, requested);
      target.removeEventListener(DEACTIVATE_EVENT, stopRequested);
      for (const style of styles.values()) style.dispose();
      styles.clear();
      owners.clear();
      inFlightDeferredStyles.clear();
      activating.clear();
    },
  };
}
