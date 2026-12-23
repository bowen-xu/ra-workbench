import {validatePluginSessionContributions, type PluginActivationContext, type PluginCapabilityContribution, type PluginCapabilityRegistration, type PluginViewContribution, type PluginViewProps, type PluginViewRegistration, type PluginSourceActionsContribution, type PluginSourceActionsProps, type PluginSourceTemplateProps, type PluginEditorContribution, type PluginEditorRuntimeProps, type PluginSessionOwnerProps, type PluginBoundSessionProps} from "@research-assistant/workbench-sdk/activation";
import type {AgentDomainSessionProps} from "@research-assistant/workbench-sdk/agent-presentation";
import {useSyncExternalStore, type ReactNode} from "react";
import type {PluginConfiguration} from "../../../core/contracts/configuration";
import type {AgentExtensionFacets} from "../../../core/contracts/agentExtensions";
import {PluginConfigurationProvider} from "../../../core/configuration/ConfigurationProvider";
import {AgentExtensionProvider} from "../../../core/extensions/AgentExtensionProvider";
import type {DeferredRuntimePlugin, LoadedRuntimePlugin, RuntimePluginLoadFailure, RuntimePluginLoadResult} from "../../../core/runtime/plugins/loader";
import {createPluginViewRegistry, type PluginViewRegistry, type PluginViewRegistryEffects} from "../../../core/runtime/plugins/viewRegistry";
import {bindBuiltinAgentExtensions} from "../../builtinAgentExtensions";
import {bindRuntimePluginConfigurations} from "./runtimePluginConfiguration";
import {awaitRuntimePluginWork, invokeRuntimePluginWork, RuntimePluginFailures, type RuntimePluginFailure, type RuntimePluginWork} from "./runtimePluginLifecycle";
import {createPluginTransport, type HostPluginTransport} from "../../../core/runtime/plugins/pluginTransport";
import type {PluginTransport} from "@research-assistant/workbench-sdk/transport";
import {createPluginCache} from "../../../core/runtime/plugins/pluginCache";
import {createReferenceNotifier} from "../../../core/runtime/plugins/referenceLinks";
import {notifyCapabilityAvailabilityChanged, provideCapabilityService, registerCapabilityActivationChecker} from "../../../core/runtime/plugins/capabilityServices";
import {registerCoreReferenceHolders} from "./coreReferenceHolders";
import {providesCapability} from "./sourceWorkspaceContribution";

export type RuntimePluginState = "discovered" | "deferred" | "activating" | "ready" | "failed" | "deactivating" | "disabled";
/** `failed` keeps the static entry routable so the shell can show the cause
 * and offer `retryDeferredView`; only disabling or a new catalog removes it. */
export type DeferredPluginViewState = "pending" | "activating" | "failed";
export interface DeferredPluginViewFailure {
  /** Stable code of the original failure, e.g. `plugin_lifecycle_timeout`. */
  readonly code: string;
  /** The failure message followed by its cause chain. */
  readonly message: string;
}
export interface DeferredPluginView {
  readonly key: string;
  readonly pluginId: string;
  readonly id: string;
  readonly title: string;
  readonly icon?: string;
  readonly priority?: number;
  readonly sourceRole?: "reader" | "editor";
  readonly homeTabId?: string;
  readonly state: DeferredPluginViewState;
  readonly error?: DeferredPluginViewFailure;
}
export interface RuntimePluginStatus {
  readonly pluginId: string;
  /** Content key supplied by the loader; absent for loader-only failures and
   * Preview inputs without a package. State must be ready before using it. */
  readonly packageKey?: string;
  readonly entryUrl: string;
  readonly version: string;
  /** Declared by the package. Core routes by these, never by the plugin id. */
  readonly provides: readonly {readonly id: string; readonly version: number}[];
  readonly state: RuntimePluginState;
  readonly error?: Error;
}
export interface RuntimePluginWorkbench {
  readonly views: PluginViewRegistry;
  readonly getDeferredViews: () => readonly DeferredPluginView[];
  readonly attachNavigation: (navigation: PluginViewRegistryEffects) => () => void;
  readonly attachDeferredActivator: (activator: (pluginId: string) => Promise<void>) => () => void;
  readonly activate: (result: RuntimePluginLoadResult) => Promise<void>;
  readonly activateDeferred: (result: RuntimePluginLoadResult) => Promise<void>;
  readonly ensureViewActivated: (viewId: string) => Promise<void>;
  readonly ensureCapabilityActivated: (capabilityId: string) => Promise<void>;
  readonly ensureSourceRoleActivated: (role: "reader" | "editor") => Promise<void>;
  readonly ensureSessionKindActivated: (kind: string) => Promise<void>;
  /** Runs a fresh activation of the lazy plugin owning `viewId`, together with
   * its failed lazy dependencies. Rejects only when no attempt can start
   * (unknown view, disposed workbench, or the original failure while its old
   * work is still pending); the attempt's outcome is published on the view. */
  readonly retryDeferredView: (viewId: string) => Promise<void>;
  readonly deactivate: (pluginId: string) => Promise<void>;
  readonly dispose: () => Promise<void>;
  readonly getSnapshot: () => readonly RuntimePluginStatus[];
  readonly subscribe: (listener: () => void) => () => void;
  /** App startup also completes this when discovery fails before activation. */
  readonly completeInitialLoad: () => void;
  readonly isInitialLoadComplete: () => boolean;
  readonly subscribeInitialLoad: (listener: () => void) => () => void;
  /** Unresolved work keeps its exact instance and CSS, including after timeout. */
  readonly retainPluginStyles: (entryUrl: string) => boolean;
}

export type RuntimePluginWorkbenchErrorCode =
  | "plugin_restart_required" | "plugin_navigation_unavailable"
  | "plugin_view_route_conflict" | "plugin_view_reserved" | "plugin_view_invalid"
  | "plugin_activation_context_closed" | "plugin_activation_failed"
  | "plugin_activation_cleanup_failed" | "plugin_deactivation_failed"
  | "plugin_lifecycle_timeout" | "plugin_workbench_disposed" | "plugin_unknown_instance"
  | "plugin_deactivation_dependency_cycle" | "plugin_capability_undeclared"
  | "plugin_dependency_failed" | "plugin_deferred_activation_incomplete" | "plugin_deferred_view_unknown";

export class RuntimePluginWorkbenchError extends Error {
  constructor(readonly code: RuntimePluginWorkbenchErrorCode, readonly pluginId: string,
    readonly entryUrl: string, options?: ErrorOptions, readonly viewId?: string,
    readonly phase?: string, readonly timeoutMs?: number) {
    super(code + ": " + pluginId + " / " + entryUrl + (viewId === undefined ? "" : " / " + viewId)
      + (phase === undefined ? "" : " / " + phase) + (timeoutMs === undefined ? "" : " / " + timeoutMs + "ms"), options);
    this.name = "RuntimePluginWorkbenchError";
  }
}

interface OwnedCleanup {
  readonly run: () => void | Promise<void>;
  work?: RuntimePluginWork;
}
interface RuntimePluginInstance {
  readonly plugin: LoadedRuntimePlugin;
  readonly dependencies: ReadonlySet<string>;
  readonly cleanups: OwnedCleanup[];
  state: RuntimePluginState;
  error?: RuntimePluginWorkbenchError;
  acceptsContext: boolean;
  retained: boolean;
  cleaning: boolean;
  activation?: RuntimePluginWork;
  deactivation?: RuntimePluginWork;
  backgroundTransport?: HostPluginTransport;
  backgroundClose?: RuntimePluginWork;
}

/** Invoke contribution hooks inside the original Core-owned providers. */
function RuntimePluginView({render, viewProps, subscribe, readPlugins}: {readonly render: PluginViewContribution["render"]; readonly viewProps: PluginViewProps;
  readonly subscribe: (listener: () => void) => () => void; readonly readPlugins: () => readonly RuntimePluginStatus[]}) {
  useSyncExternalStore(subscribe, readPlugins);
  return render(viewProps);
}

function scopedContribution(view: PluginViewContribution, facets: AgentExtensionFacets,
  configuration: PluginConfiguration | undefined, current: () => void,
  subscribe: (listener: () => void) => () => void, isDisabled: () => boolean,
  readPlugins: () => readonly RuntimePluginStatus[], includeSessions: boolean): PluginViewContribution {
  const render = view.render;
  const scopedFacets = view.agent === undefined ? facets : Object.freeze({...facets, domain: view.agent});
  const scoped = (content: ReactNode) => <AgentExtensionProvider value={scopedFacets}>{configuration
      ? <PluginConfigurationProvider value={configuration}>{content}</PluginConfigurationProvider> : content}</AgentExtensionProvider>;
  const sourceActionsInput = view.sourceActions;
  const ObjectActions = sourceActionsInput?.ObjectActions, SourceTemplateDialog = sourceActionsInput?.TemplateDialog;
  const openDetail = sourceActionsInput?.openDetail;
  const restore = view.restore, readActiveTabId = restore?.readActiveTabId;
  const editorInput = view.editor;
  const Runtime = editorInput?.Runtime, Session = editorInput?.Session;
  const OwnerRuntime = includeSessions ? view.sessionOwner?.Runtime : undefined;
  const scopedRuntime = Runtime ? (props: PluginEditorRuntimeProps) =>
    scoped(<Runtime {...props} isDisabled={isDisabled} subscribe={subscribe}/>) : undefined;
  const editor: PluginEditorContribution | undefined = view.editor && scopedRuntime && Session ? {
    Runtime: scopedRuntime,
    Session: (props: AgentDomainSessionProps) => scoped(<Session {...props}/>),
  } : undefined;
  const sessionOwner = OwnerRuntime ? {Runtime: OwnerRuntime === Runtime && scopedRuntime ? scopedRuntime :
    (props: PluginSessionOwnerProps) => scoped(<OwnerRuntime {...props} isDisabled={isDisabled} subscribe={subscribe}/>)} : undefined;
  const sessions = includeSessions ? view.sessions?.map(({kind, Session: SessionComponent}) => ({kind,
    Session: (props: PluginBoundSessionProps) => scoped(<SessionComponent {...props}/>)})) : undefined;
  const sourceActions: PluginSourceActionsContribution | undefined = sourceActionsInput && {
    ...(ObjectActions ? {ObjectActions: (props: PluginSourceActionsProps) => {
      const disabled = useSyncExternalStore(subscribe, isDisabled);
      return scoped(<ObjectActions {...props} disabled={disabled || props.disabled === true}/>);
    }} : {}),
    ...(SourceTemplateDialog ? {TemplateDialog: (props: PluginSourceTemplateProps) => {
      const disabled = useSyncExternalStore(subscribe, isDisabled);
      return scoped(<SourceTemplateDialog {...props} disabled={disabled || props.disabled === true}/>);
    }} : {}),
    ...(openDetail ? {openDetail: (id: string) => {current(); openDetail(id);}} : {}),
  };
  return {id: view.id, title: view.title, ...(view.sourceRole === undefined ? {} : {sourceRole: view.sourceRole}),
    ...(view.icon === undefined ? {} : {icon: view.icon}),
    ...(view.priority === undefined ? {} : {priority: view.priority}),
    ...(restore && readActiveTabId ? {restore: {homeTabId: restore.homeTabId,
      readActiveTabId: () => {current(); return readActiveTabId.call(restore);}}} : {}),
    ...(sourceActions ? {sourceActions} : {}),
    ...(editor ? {editor} : {}),
    ...(sessionOwner ? {sessionOwner} : {}),
    ...(sessions ? {sessions} : {}),
    render: props => scoped(<RuntimePluginView render={render} viewProps={props} subscribe={subscribe} readPlugins={readPlugins}/>)};
}

type RuntimePluginManifestValue = DeferredRuntimePlugin["manifest"];
type RuntimePluginBinding = RuntimePluginLoadResult["bindings"][number];

/** Optional providers are capability fallbacks. Their removal must leave the
 * consumer mounted so it can surface an explicit unavailable diagnostic while
 * preserving Core-owned records. Only bindings declared as required make a
 * consumer a teardown dependent. An undeclared binding remains required for
 * compatibility with the narrow internal test/catalog contract. */
function requiredBindingProviders(manifest: RuntimePluginManifestValue, bindings: readonly RuntimePluginBinding[]): string[] {
  const providers: string[] = [];
  for (const binding of bindings) {
    if (binding.pluginId !== manifest.id || binding.provider === "core" || binding.provider === manifest.id) continue;
    const optional = manifest.consumes.optional.some(requirement => requirement.id === binding.capabilityId
      && (requirement.provider === undefined || requirement.provider === binding.provider));
    if (!optional) providers.push(binding.provider);
  }
  return providers;
}

const FAILURE_MESSAGE_LIMIT = 500;
function failureText(reason: unknown): string {
  const text = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : String(reason);
  return text.length > FAILURE_MESSAGE_LIMIT ? text.slice(0, FAILURE_MESSAGE_LIMIT) + "…" : text;
}

/** Keeps the stable code and the real cause chain of one activation failure. */
function describeDeferredFailure(reason: Error): DeferredPluginViewFailure {
  const code = (reason as {code?: unknown}).code;
  const parts = [failureText(reason)];
  const pending: unknown[] = [reason.cause];
  for (let depth = 0; pending.length > 0 && depth < 8; depth += 1) {
    const cause = pending.shift();
    if (cause === undefined) continue;
    if (cause instanceof AggregateError) pending.push(...cause.errors);
    else parts.push(failureText(cause));
    if (cause instanceof Error) pending.push(cause.cause);
  }
  return Object.freeze({code: typeof code === "string" && code ? code : "plugin_activation_failed",
    message: parts.join(" · cause: ")});
}

/** Internal App assembly, not an SDK service. Core save owners and shared
 * runtimes outlive each package. No timeout authorizes forced disposal.
 * `isolateActivationFailures` keeps unrelated plugins starting when one
 * package fails to activate; its required dependents are reported as blocked. */
export function createRuntimePluginWorkbench({storage, lifecycleTimeoutMs = 30_000, isolateActivationFailures = false}: {
  readonly storage: Storage; readonly lifecycleTimeoutMs?: number; readonly isolateActivationFailures?: boolean;
}): RuntimePluginWorkbench {
  if (!Number.isSafeInteger(lifecycleTimeoutMs) || lifecycleTimeoutMs <= 0 || lifecycleTimeoutMs > 2_147_483_647)
    throw new Error("plugin_lifecycle_timeout_invalid");
  const instances = new Map<string, RuntimePluginInstance>();
  const deferredPlugins = new Map<string, DeferredRuntimePlugin>();
  const loadFailures = new Map<string, RuntimePluginLoadFailure>();
  const listeners = new Set<() => void>();
  const initialLoadListeners = new Set<() => void>();
  const stopping = new Map<string, Promise<void>>();
  const pendingDeferredActivations = new Map<string, Promise<void>>();
  /** Failures of lazy plugins that have no failed instance to carry them:
   * load/import failures, activator rejections and incomplete deliveries. */
  const deferredFailures = new Map<string, Error>();
  let snapshot: readonly RuntimePluginStatus[] = Object.freeze([]);
  let deferredViewsSnapshot: readonly DeferredPluginView[] = Object.freeze([]);
  let deferredActivator: ((pluginId: string) => Promise<void>) | undefined;
  let initialLoadComplete = false;
  let navigation: {readonly effects: PluginViewRegistryEffects} | undefined;
  // Lifecycle work is serialized per plugin, not globally: each operation
  // names the plugins it touches (its dependency closure, or a teardown's
  // dependents) and waits only for earlier work sharing one of them. Two
  // plugins in one dependency component therefore keep their order and their
  // activate/deactivate exclusion, while a 30s timeout of one plugin never
  // delays an unrelated lazy activation. All lane tails are captured at
  // enqueue time, so waits always point at earlier work and cannot cycle.
  const lanes = new Map<string, Promise<void>>();
  // Whole-catalog reconciliation and disposal rewrite every plugin's maps, so
  // they stay behind a global barrier that waits for, and holds back, all lanes.
  let barrier: Promise<void> = Promise.resolve();
  let disposed = false;
  let disposing: Promise<void> | undefined;
  // Core's own objects answer the handshakes of the reference notices for as
  // long as this workbench has plugins to tell them.
  const releaseReferenceHolders = registerCoreReferenceHolders();
  const deferredFailure = (pluginId: string): Error | undefined => {
    const instance = instances.get(pluginId);
    if (instance?.state === "failed") return instance.error ?? deferredFailures.get(pluginId);
    return deferredFailures.get(pluginId);
  };
  const publish = (): void => {
    const activeEntries: RuntimePluginStatus[] = [...instances.values()].map(instance => Object.freeze({
      pluginId: instance.plugin.manifest.id, entryUrl: instance.plugin.entryUrl,
      ...(instance.plugin.packageKey === undefined ? {} : {packageKey: instance.plugin.packageKey}),
      version: instance.plugin.manifest.version, provides: instance.plugin.manifest.provides, state: instance.state,
      ...(instance.error === undefined ? {} : {error: instance.error}),
    }));
    const nextDeferredViews: DeferredPluginView[] = [];
    for (const [pluginId, deferred] of deferredPlugins) {
      const instance = instances.get(pluginId);
      const failure = deferredFailure(pluginId);
      if (!instance) {
        activeEntries.push(Object.freeze({
          pluginId,
          packageKey: deferred.packageKey,
          entryUrl: deferred.entryUrl,
          version: deferred.manifest.version,
          provides: deferred.manifest.provides,
          state: failure ? "failed" : "deferred",
          ...(failure ? {error: failure} : {}),
        }));
      }
      if (instance?.state === "ready" || instance?.state === "disabled") continue;
      // A failed lazy plugin keeps its entry so navigation stays on its route.
      const state: DeferredPluginViewState = failure ? "failed"
        : pendingDeferredActivations.has(pluginId) || instance !== undefined ? "activating" : "pending";
      const described = failure ? describeDeferredFailure(failure) : undefined;
      for (const view of deferred.manifest.contributes?.views ?? []) {
        nextDeferredViews.push(Object.freeze({
          key: `deferred:${pluginId}/${view.id}`,
          pluginId,
          id: view.id,
          title: view.title,
          ...(view.icon === undefined ? {} : {icon: view.icon}),
          ...(view.priority === undefined ? {} : {priority: view.priority}),
          ...(view.sourceRole === undefined ? {} : {sourceRole: view.sourceRole}),
          ...(view.homeTabId === undefined ? {} : {homeTabId: view.homeTabId}),
          state,
          ...(described ? {error: described} : {}),
        }));
      }
    }
    for (const [pluginId, failure] of loadFailures) {
      if (instances.has(pluginId) || deferredPlugins.has(pluginId)) continue;
      activeEntries.push(Object.freeze({
        pluginId,
        entryUrl: failure.packageKey ? `ra-workbench://app/plugins/${failure.packageKey}` : "<load>",
        version: "",
        provides: [],
        state: "failed",
        error: failure.error,
      }));
    }
    snapshot = Object.freeze(activeEntries);
    deferredViewsSnapshot = Object.freeze(nextDeferredViews);
    for (const listener of [...listeners]) listener();
  };
  const subscribe = (listener: () => void) => {
    const subscribed = (): void => listener(); listeners.add(subscribed);
    return () => { listeners.delete(subscribed); };
  };
  const completeInitialLoad = (): void => {
    if (initialLoadComplete) return;
    initialLoadComplete = true;
    for (const listener of [...initialLoadListeners]) listener();
  };
  const error = (instance: RuntimePluginInstance, code: RuntimePluginWorkbenchErrorCode,
    options?: ErrorOptions, phase?: string, viewId?: string): RuntimePluginWorkbenchError =>
    new RuntimePluginWorkbenchError(code, instance.plugin.manifest.id, instance.plugin.entryUrl,
      options, viewId, phase, code === "plugin_lifecycle_timeout" ? lifecycleTimeoutMs : undefined);
  const wait = (instance: RuntimePluginInstance, work: RuntimePluginWork, deadline: number, phase: string): Promise<void> =>
    awaitRuntimePluginWork(work, deadline, () => error(instance, "plugin_lifecycle_timeout", undefined, phase));
  const transition = (instance: RuntimePluginInstance, state: RuntimePluginState, failure?: RuntimePluginWorkbenchError): void => {
    const previous = instance.state;
    instance.state = state;
    if (failure === undefined) delete instance.error; else instance.error = failure;
    publish();
    if (state === "ready" || previous === "ready" || (state === "failed" && previous === "activating")) notifyCapabilityAvailabilityChanged();
  };
  const requireContext = (instance: RuntimePluginInstance): void => {
    if (disposed || !instance.acceptsContext || instances.get(instance.plugin.manifest.id) !== instance)
      throw error(instance, "plugin_activation_context_closed");
  };
  const requireNavigation = (pluginId: string, viewId: string): PluginViewRegistryEffects => {
    if (!navigation) throw new RuntimePluginWorkbenchError("plugin_navigation_unavailable", pluginId, "<navigation>", undefined, viewId);
    return navigation.effects;
  };
  const views = createPluginViewRegistry({
    open: (view, signal) => requireNavigation(view.pluginId, view.id).open(view, signal),
    prepareClose: (view, signal) => requireNavigation(view.pluginId, view.id).prepareClose(view, signal),
  }, {closeTimeoutMs: lifecycleTimeoutMs});
  /** `afterBarrier: false` is only for work enqueued by the global operation
   * itself, which already waited for everything before it. */
  const enqueueScoped = <T,>(scope: ReadonlySet<string>, run: () => Promise<T>, afterBarrier = true): Promise<T> => {
    const previous = [...(afterBarrier ? [barrier] : []), ...[...scope].flatMap(id => lanes.get(id) ?? [])];
    const pending = Promise.all(previous).then(run);
    const settled = pending.then(() => undefined, () => undefined);
    for (const id of scope) lanes.set(id, settled);
    void settled.then(() => { for (const id of scope) if (lanes.get(id) === settled) lanes.delete(id); });
    return pending;
  };
  const enqueueGlobal = <T,>(run: () => Promise<T>): Promise<T> => {
    const pending = Promise.all([barrier, ...lanes.values()]).then(run);
    barrier = pending.then(() => undefined, () => undefined);
    return pending;
  };
  /** The plugins an activation touches: itself and its required providers. */
  const dependencyScope = (seeds: Iterable<string>, bindings: readonly RuntimePluginBinding[] = [],
    manifests: ReadonlyMap<string, RuntimePluginManifestValue> = new Map()): Set<string> => {
    const scope = new Set<string>(), stack = [...seeds];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (scope.has(id)) continue;
      scope.add(id);
      const instance = instances.get(id);
      if (instance) stack.push(...instance.dependencies);
      const manifest = manifests.get(id) ?? instance?.plugin.manifest ?? deferredPlugins.get(id)?.manifest;
      if (manifest) stack.push(...manifest.dependencies.required.map(dependency => dependency.id),
        ...requiredBindingProviders(manifest, bindings));
    }
    return scope;
  };
  /** The plugins a teardown touches: itself and every instance depending on it. */
  const dependentScope = (seeds: Iterable<string>): Set<string> => {
    const scope = new Set(seeds);
    for (let grew = true; grew;) {
      grew = false;
      for (const [id, instance] of instances) {
        if (scope.has(id) || ![...instance.dependencies].some(dependency => scope.has(dependency))) continue;
        scope.add(id); grew = true;
      }
    }
    return scope;
  };
  const runCleanups = async (instance: RuntimePluginInstance, deadline: number, rollback: boolean): Promise<void> => {
    instance.cleaning = true;
    const failures: unknown[] = [];
    try {
      for (const cleanup of [...instance.cleanups].reverse()) {
        if (Date.now() >= deadline) throw error(instance, "plugin_lifecycle_timeout", undefined, "cleanup");
        cleanup.work ??= invokeRuntimePluginWork(cleanup.run);
        try { await wait(instance, cleanup.work, deadline, "cleanup"); }
        catch (cause) {
          if (!rollback) throw cause;
          failures.push(cause);
          if (cleanup.work.state === "pending") break;
        }
      }
    } finally { instance.cleaning = false; }
    if (failures.length) throw new AggregateError(failures, "Plugin owned cleanup failed");
  };
  const activatePlugin = async (instance: RuntimePluginInstance, facets: AgentExtensionFacets, configuration?: PluginConfiguration): Promise<void> => {
    const {plugin} = instance, pluginId = plugin.manifest.id;
    // Preview and older package formats have no package-backed declaration.
    // This structural check is not provider authority; routing must still ask Core.
    const includeSessions = plugin.packageKey !== undefined && plugin.manifest.formatVersion === 3;
    const validateSessions = (candidate?: PluginViewContribution): void => {
      if (!includeSessions) return;
      const registered = views.getSnapshot().filter(view => view.pluginId === pluginId);
      const contributions = candidate ? [...registered, candidate] : registered;
      if (!contributions.some(view => view.sessions !== undefined || view.sessionOwner !== undefined)) return;
      const raw = plugin.manifest.formatVersion === 3 ? plugin.manifest.agent?.submissionKinds : undefined;
      let kinds: string[];
      if (raw === undefined) kinds = [];
      else if (Array.isArray(raw) && raw.every(value => value !== null && typeof value === "object"
        && !Array.isArray(value) && typeof (value as {kind?: unknown}).kind === "string"))
        kinds = raw.map(value => (value as {kind: string}).kind);
      else throw error(instance, "plugin_view_invalid");
      try {validatePluginSessionContributions(contributions, kinds);}
      catch (cause) {throw error(instance, "plugin_view_invalid", {cause});}
    };
    instance.acceptsContext = true; instance.retained = true;
    transition(instance, "activating");
    // Saves run while this view prepares to close and while it cleans up, so
    // the transport stays open until the plugin's own cleanups have finished.
    const background = plugin.packageKey !== undefined && plugin.manifest.formatVersion === 3
      && Array.isArray(plugin.manifest.data?.backgroundWork) && plugin.manifest.data.backgroundWork.length > 0;
    const transport = createPluginTransport({pluginId, packageKey: plugin.packageKey, ...(background ? {backgroundInstanceId:crypto.randomUUID()} : {}), capabilities: plugin.manifest.provides,
      admit: () => {
        if (!instance.retained || instances.get(pluginId) !== instance) throw error(instance, "plugin_activation_context_closed");
      },
      isActive: () => !disposed && instance.acceptsContext && instances.get(pluginId) === instance});
    instance.cleanups.push({run: () => transport.close()});
    // The cache belongs to the same instance and namespace; it ends with it.
    const cache = createPluginCache({pluginId, packageKey: plugin.packageKey,
      admit: () => {
        if (!instance.retained || instances.get(pluginId) !== instance) throw error(instance, "plugin_activation_context_closed");
      }});
    instance.cleanups.push({run: () => cache.close()});
    // Reference notices belong to the same instance and end with it.
    const references = createReferenceNotifier({admit: () => {
      if (!instance.retained || instances.get(pluginId) !== instance) throw error(instance, "plugin_activation_context_closed");
    }});
    // Lifecycle control stays with the host. This is a correctness boundary,
    // not a sandbox for code running in the same renderer.
    const pluginTransport: PluginTransport = Object.freeze({packageKey:transport.packageKey,request:transport.request,
      ...(transport.requestExact === undefined ? {} : {requestExact:transport.requestExact}),
      ...(transport.startBackground === undefined ? {} : {startBackground:transport.startBackground}),
      ...(transport.waitBackground === undefined ? {} : {waitBackground:transport.waitBackground}),
      prepareSettlement:transport.prepareSettlement,isActive:transport.isActive,onClose:transport.onClose});
    const context: PluginActivationContext = Object.freeze({pluginId, apiVersion: 1, transport:pluginTransport,
      ...(configuration === undefined ? {} : {configuration}), cache, references,
      provideCapability(contribution: PluginCapabilityContribution): PluginCapabilityRegistration {
        requireContext(instance);
        if (!contribution || typeof contribution !== "object" || typeof contribution.service !== "object" || contribution.service === null
          || !providesCapability(plugin.manifest, contribution)) throw error(instance, "plugin_capability_undeclared");
        const release = provideCapabilityService({id: contribution.id, version: contribution.version, pluginId, packageKey: plugin.packageKey,
          service: contribution.service,
          available: () => !disposed && instance.state === "ready" && instance.acceptsContext && instances.get(pluginId) === instance});
        instance.cleanups.push({run: release});
        return Object.freeze({dispose: release});
      },
      registerView(view: PluginViewContribution): PluginViewRegistration {
        requireContext(instance);
        if (!view || typeof view !== "object" || Array.isArray(view) || typeof view.id !== "string"
          || view.id.length > 128 || !/^[a-z][a-zA-Z0-9_-]*$/u.test(view.id)
          || typeof view.title !== "string" || !view.title.trim() || view.title.length > 256
          || /[\u0000-\u001f\u007f]/u.test(view.title) || typeof view.render !== "function"
          || (view.priority !== undefined && !Number.isFinite(view.priority))
          // A component, also one wrapped by forwardRef or memo.
          || (view.icon !== undefined && typeof view.icon !== "function" && !(typeof view.icon === "object" && view.icon !== null && "$$typeof" in view.icon)))
          throw error(instance, "plugin_view_invalid");
        if (view.id === "settings") throw error(instance, "plugin_view_reserved", undefined, undefined, view.id);
        if (views.getSnapshot().some(existing => existing.id === view.id && existing.pluginId !== pluginId))
          throw error(instance, "plugin_view_route_conflict", undefined, undefined, view.id);
        if (view.restore !== undefined && (!view.restore || typeof view.restore !== "object" || Array.isArray(view.restore)
          || Object.keys(view.restore).some(key => key !== "homeTabId" && key !== "readActiveTabId")
          || typeof view.restore.homeTabId !== "string" || !view.restore.homeTabId
          || typeof view.restore.readActiveTabId !== "function")) throw error(instance, "plugin_view_invalid");
        if (view.sourceActions !== undefined && (!view.sourceActions || typeof view.sourceActions !== "object" || Array.isArray(view.sourceActions)
          || Object.keys(view.sourceActions).some(key => !["ObjectActions", "TemplateDialog", "openDetail"].includes(key))
          || view.sourceRole !== "reader"
          || [view.sourceActions.ObjectActions, view.sourceActions.TemplateDialog, view.sourceActions.openDetail]
            .some(value => value !== undefined && typeof value !== "function")))
          throw error(instance, "plugin_view_invalid");
        if (view.editor !== undefined && (!view.editor || typeof view.editor !== "object" || Array.isArray(view.editor)
          || Reflect.ownKeys(view.editor).length !== 2
          || Reflect.ownKeys(view.editor).some(key => key !== "Runtime" && key !== "Session")
          || view.sourceRole !== "editor"
          || typeof view.editor.Runtime !== "function" || typeof view.editor.Session !== "function"))
          throw error(instance, "plugin_view_invalid");
        validateSessions(view);
        const registration = views.register(pluginId, scopedContribution(view, facets, configuration, () => requireContext(instance), subscribe,
          () => disposed || instance.state !== "ready" || !instance.acceptsContext || instances.get(pluginId) !== instance, () => snapshot, includeSessions));
        let cleanupDisposal: RuntimePluginWork | undefined;
        const owned: PluginViewRegistration = {
          open() {
            try { requireContext(instance); } catch (cause) { return Promise.reject(cause); }
            return wait(instance, invokeRuntimePluginWork(() => registration.open()), Date.now() + lifecycleTimeoutMs, "view.open");
          },
          dispose() {
            if (instance.cleaning) {
              cleanupDisposal ??= invokeRuntimePluginWork(() => registration.dispose());
              return cleanupDisposal.promise;
            }
            if (instance.state === "disabled") return Promise.resolve();
            try { requireContext(instance); } catch (cause) { return Promise.reject(cause); }
            return wait(instance, invokeRuntimePluginWork(() => registration.dispose()), Date.now() + lifecycleTimeoutMs, "view.dispose");
          },
        };
        instance.cleanups.push({run: () => owned.dispose()});
        return owned;
      },
      onDispose(dispose: () => void | Promise<void>): void {
        requireContext(instance);
        instance.cleanups.push({run: dispose});
      },
    });
    instance.activation = invokeRuntimePluginWork(async () => {
      if (background) {
        await transport.openBackgroundWork();
        instance.backgroundTransport = transport;
      }
      await plugin.module.activate(context);
    });
    try {
      await wait(instance, instance.activation, Date.now() + lifecycleTimeoutMs, "activate");
      validateSessions();
      transition(instance, "ready");
    } catch (cause) {
      instance.acceptsContext = false;
      // An unresolved activate may still own accepted work. Do not run cleanup
      // concurrently, or let its eventual settlement claim a ready instance.
      if (instance.activation.state === "pending") {
        const failure = error(instance, "plugin_lifecycle_timeout", {cause}, "activate");
        transition(instance, "failed", failure); throw failure;
      }
      try {
        if (instance.backgroundTransport) {
          instance.backgroundClose ??= invokeRuntimePluginWork(() => instance.backgroundTransport!.closeBackgroundWork());
          await wait(instance, instance.backgroundClose, Date.now() + lifecycleTimeoutMs, "background.settlement");
        }
        await runCleanups(instance, Date.now() + lifecycleTimeoutMs, true);
      }
      catch (cleanupCause) {
        const failures = cleanupCause instanceof AggregateError ? cleanupCause.errors : [cleanupCause];
        const failure = error(instance, "plugin_activation_cleanup_failed", {
          cause: new AggregateError([cause, ...failures], "Plugin activation and owned cleanup failed"),
        });
        transition(instance, "failed", failure); throw failure;
      }
      instance.retained = false;
      const failure = error(instance, "plugin_activation_failed", {cause});
      transition(instance, "failed", failure); throw failure;
    }
  };
  const apply = async (result: RuntimePluginLoadResult): Promise<void> => {
    if (disposed) throw new RuntimePluginWorkbenchError("plugin_workbench_disposed", "<workbench>", "<workbench>");
    const isolate = isolateActivationFailures;
    const failures: RuntimePluginFailure[] = [];
    const failedIds = new Set<string>();
    const failedErrors = new Map<string, Error>();
    const record = (failure: RuntimePluginFailure): void => {
      failedIds.add(failure.pluginId);
      failedErrors.set(failure.pluginId, failure.error);
      failures.push(failure);
    };
    loadFailures.clear();
    deferredPlugins.clear();
    deferredFailures.clear();
    for (const deferred of result.deferred ?? []) {
      deferredPlugins.set(deferred.manifest.id, deferred);
    }
    if (isolate) for (const failure of result.failures ?? []) {
      loadFailures.set(failure.pluginId, failure);
      record(failure);
    }
    for (const [pluginId, instance] of instances) {
      if (instance.state === "failed" && instance.retained) {
        // A retained failure still owns unresolved work and is never replayed.
        if (!isolate) throw instance.error;
        record({pluginId, error: instance.error ?? error(instance, "plugin_activation_failed")});
        continue;
      }
      const next = result.plugins.find(plugin => plugin.manifest.id === pluginId);
      const nextDeferred = deferredPlugins.get(pluginId);
      if (nextDeferred && nextDeferred.entryUrl === instance.plugin.entryUrl
        && nextDeferred.packageKey === instance.plugin.packageKey
        && nextDeferred.manifest.version === instance.plugin.manifest.version) {
        deferredPlugins.delete(pluginId);
        continue;
      }
      if ((instance.retained && !next) || (next && (next.entryUrl !== instance.plugin.entryUrl
        || next.packageKey !== instance.plugin.packageKey || next.manifest.version !== instance.plugin.manifest.version)))
        throw error(instance, "plugin_restart_required");
      if (!next && !instance.retained) instances.delete(pluginId);
    }
    const facets = bindBuiltinAgentExtensions(result.plugins.map(plugin => plugin.manifest), result.bindings);
    const configurations = bindRuntimePluginConfigurations(storage, result.plugins);
    for (const plugin of result.plugins) {
      const existing = instances.get(plugin.manifest.id);
      if (existing?.state === "ready" || (existing?.state === "failed" && existing.retained)) continue;
      // Optional providers are capability fallbacks. Their removal must leave
      // the consumer mounted so it can surface an explicit unavailable
      // diagnostic while preserving Core-owned records. Only required
      // manifest dependencies, plus bindings declared as required, make a
      // consumer a teardown dependent. An undeclared binding remains required
      // for compatibility with the narrow internal test/catalog contract. A
      // provider that failed before activation counts for isolated rounds too.
      const dependencies = new Set(plugin.manifest.dependencies.required
        .filter(dependency => (isolate && failedIds.has(dependency.id))
          || result.plugins.some(candidate => candidate.manifest.id === dependency.id))
        .map(dependency => dependency.id));
      for (const provider of requiredBindingProviders(plugin.manifest, result.bindings)) dependencies.add(provider);
      instances.set(plugin.manifest.id, {plugin, dependencies, state: "discovered", cleanups: [],
        acceptsContext: false, retained: false, cleaning: false});
    }
    publish();
    if (deferredPlugins.size > 0) notifyCapabilityAvailabilityChanged();
    for (const plugin of result.plugins) {
      if (disposed) throw new RuntimePluginWorkbenchError("plugin_workbench_disposed", "<workbench>", "<workbench>");
      const pluginId = plugin.manifest.id;
      const instance = instances.get(pluginId);
      if (!instance || instance.state === "ready") continue;
      if (!isolate) {
        const extensions = facets.get(pluginId);
        if (!extensions) throw new Error("agent_extension_consumer_unavailable: " + pluginId);
        await activatePlugin(instance, extensions, configurations.get(pluginId));
        continue;
      }
      // A retained failure was recorded above and is never replayed.
      if (instance.state === "failed") continue;
      // A failed package takes only its required dependents with it. They are
      // never activated, so nothing of theirs needs a later rollback.
      const failedDep = [...instance.dependencies].find(depId => failedIds.has(depId));
      if (failedDep !== undefined) {
        const failure = error(instance, "plugin_dependency_failed", {cause: failedErrors.get(failedDep)}, failedDep);
        transition(instance, "failed", failure);
        record({pluginId, error: failure});
        continue;
      }
      try {
        const extensions = facets.get(pluginId);
        if (!extensions) throw new Error("agent_extension_consumer_unavailable: " + pluginId);
        await activatePlugin(instance, extensions, configurations.get(pluginId));
      } catch (cause) {
        record({pluginId, error: cause instanceof RuntimePluginWorkbenchError ? cause
          : error(instance, "plugin_activation_failed", {cause})});
      }
    }
    // Workbench-level failures above still reject apply() directly. Only this
    // class reports isolated plugin failures after their healthy peers activated.
    if (isolate && failures.length > 0) throw new RuntimePluginFailures(failures);
  };
  const applyDeferred = async (result: RuntimePluginLoadResult): Promise<void> => {
    if (disposed) throw new RuntimePluginWorkbenchError("plugin_workbench_disposed", "<workbench>", "<workbench>");
    const isolate = isolateActivationFailures;
    const failures: RuntimePluginFailure[] = [];
    const failedIds = new Set<string>();
    const failedErrors = new Map<string, Error>();
    for (const [id, failure] of loadFailures) {
      failedIds.add(id);
      failedErrors.set(id, failure.error);
    }
    const record = (failure: RuntimePluginFailure): void => {
      failedIds.add(failure.pluginId);
      failedErrors.set(failure.pluginId, failure.error);
      failures.push(failure);
      if (isolate) loadFailures.set(failure.pluginId, failure);
    };
    if (isolate) for (const failure of result.failures ?? []) {
      if (deferredPlugins.has(failure.pluginId)) deferredFailures.set(failure.pluginId, failure.error);
      record(failure);
    }
    const allPlugins: LoadedRuntimePlugin[] = [
      ...[...instances.values()].map(instance => instance.plugin),
      ...result.plugins.filter(plugin => !instances.has(plugin.manifest.id)),
    ];
    const facets = bindBuiltinAgentExtensions(allPlugins.map(plugin => plugin.manifest), result.bindings);
    const configurations = bindRuntimePluginConfigurations(storage, result.plugins);
    for (const plugin of result.plugins) {
      const existing = instances.get(plugin.manifest.id);
      if (existing?.state === "ready" || (existing?.state === "failed" && existing.retained)) continue;
      const dependencies = new Set(plugin.manifest.dependencies.required
        .filter(dependency => (isolate && failedIds.has(dependency.id))
          || allPlugins.some(candidate => candidate.manifest.id === dependency.id))
        .map(dependency => dependency.id));
      for (const provider of requiredBindingProviders(plugin.manifest, result.bindings)) dependencies.add(provider);
      deferredFailures.delete(plugin.manifest.id);
      loadFailures.delete(plugin.manifest.id);
      instances.set(plugin.manifest.id, {plugin, dependencies, state: "discovered", cleanups: [],
        acceptsContext: false, retained: false, cleaning: false});
    }
    publish();
    for (const plugin of result.plugins) {
      if (disposed) throw new RuntimePluginWorkbenchError("plugin_workbench_disposed", "<workbench>", "<workbench>");
      const pluginId = plugin.manifest.id;
      const instance = instances.get(pluginId);
      if (!instance || instance.state === "ready") continue;
      if (!isolate) {
        const extensions = facets.get(pluginId);
        if (!extensions) throw new Error("agent_extension_consumer_unavailable: " + pluginId);
        try {
          await activatePlugin(instance, extensions, configurations.get(pluginId));
          deferredPlugins.delete(pluginId);
          deferredFailures.delete(pluginId);
          loadFailures.delete(pluginId);
          publish();
        } catch (cause) {
          const failure = cause instanceof RuntimePluginWorkbenchError ? cause
            : error(instance, "plugin_activation_failed", {cause});
          if (deferredPlugins.has(pluginId)) deferredFailures.set(pluginId, failure);
          publish();
          throw cause;
        }
        continue;
      }
      if (instance.state === "failed") {
        const failure = instance.error ?? error(instance, "plugin_activation_failed");
        if (deferredPlugins.has(pluginId)) deferredFailures.set(pluginId, failure);
        publish();
        record({pluginId, error: failure});
        continue;
      }
      const failedDep = [...instance.dependencies].find(depId => failedIds.has(depId));
      if (failedDep !== undefined) {
        const failure = error(instance, "plugin_dependency_failed", {cause: failedErrors.get(failedDep)}, failedDep);
        if (deferredPlugins.has(pluginId)) deferredFailures.set(pluginId, failure);
        transition(instance, "failed", failure);
        record({pluginId, error: failure});
        continue;
      }
      try {
        const extensions = facets.get(pluginId);
        if (!extensions) throw new Error("agent_extension_consumer_unavailable: " + pluginId);
        await activatePlugin(instance, extensions, configurations.get(pluginId));
        deferredPlugins.delete(pluginId);
        deferredFailures.delete(pluginId);
        loadFailures.delete(pluginId);
        publish();
      } catch (cause) {
        const failure = cause instanceof RuntimePluginWorkbenchError ? cause
          : error(instance, "plugin_activation_failed", {cause});
        if (deferredPlugins.has(pluginId)) deferredFailures.set(pluginId, failure);
        publish();
        record({pluginId, error: failure});
      }
    }
    if (isolate && failures.length > 0) throw new RuntimePluginFailures(failures);
  };
  const recordDeferredFailure = (pluginId: string, failure: Error): void => {
    if (!deferredPlugins.has(pluginId)) return;
    deferredFailures.set(pluginId, failure);
    if (isolateActivationFailures) {
      const deferred = deferredPlugins.get(pluginId);
      loadFailures.set(pluginId, {pluginId, ...(deferred?.packageKey ? {packageKey: deferred.packageKey} : {}), error: failure});
    }
    publish();
  };
  const triggerDeferredPlugins = (pluginIds: readonly string[], retry = false): Promise<void> => {
    if (disposed || !deferredActivator || pluginIds.length === 0) return Promise.resolve();
    const activator = deferredActivator;
    const tasks: Promise<void>[] = [];
    for (const pluginId of pluginIds) {
      if (!deferredPlugins.has(pluginId)) continue;
      const existing = instances.get(pluginId);
      if (existing?.state === "ready") continue;
      if (!retry && (existing?.state === "failed" || deferredFailure(pluginId) !== undefined)) continue;
      let pending = pendingDeferredActivations.get(pluginId);
      if (!pending) {
        const run = (async () => {
          try {
            await activator(pluginId);
          } catch (cause) {
            const matched = cause instanceof RuntimePluginFailures
              ? cause.failures.find(item => item.pluginId === pluginId)?.error
              : undefined;
            if (matched) recordDeferredFailure(pluginId, matched);
            else if (deferredFailure(pluginId) === undefined) {
              recordDeferredFailure(pluginId, cause instanceof Error ? cause : new Error(String(cause)));
            }
            return;
          }
          if (deferredPlugins.has(pluginId) && deferredFailure(pluginId) === undefined && instances.get(pluginId)?.state !== "ready") {
            const deferred = deferredPlugins.get(pluginId);
            recordDeferredFailure(pluginId, new RuntimePluginWorkbenchError(
              "plugin_deferred_activation_incomplete", pluginId, deferred?.entryUrl ?? "<deferred>"));
          }
        })();
        pending = run.finally(() => {
          if (pendingDeferredActivations.get(pluginId) === pending) pendingDeferredActivations.delete(pluginId);
          publish();
          if (instances.get(pluginId)?.state !== "ready") notifyCapabilityAvailabilityChanged();
        });
        pendingDeferredActivations.set(pluginId, pending);
        publish();
        notifyCapabilityAvailabilityChanged();
      }
      tasks.push(pending);
    }
    return tasks.length === 0 ? Promise.resolve() : Promise.all(tasks).then(() => undefined);
  };
  const matchingDeferredPlugins = (predicate: (deferred: DeferredRuntimePlugin) => boolean): string[] => {
    const matched: string[] = [];
    for (const [pluginId, deferred] of deferredPlugins) {
      if (predicate(deferred)) matched.push(pluginId);
    }
    return matched;
  };
  const releaseCapabilityChecker = registerCapabilityActivationChecker(capabilityId => {
    for (const pluginId of matchingDeferredPlugins(deferred =>
      deferred.activationEvents.includes(`onCapability:${capabilityId}`)
      || deferred.manifest.provides.some(cap => cap.id === capabilityId))) {
      if (pendingDeferredActivations.has(pluginId)) return true;
      if (instances.get(pluginId)?.state === "activating") return true;
    }
    for (const instance of instances.values()) {
      if (instance.state === "activating"
        && instance.plugin.manifest.provides.some(cap => cap.id === capabilityId)) {
        return true;
      }
    }
    return false;
  });
  const stopInstance = async (instance: RuntimePluginInstance): Promise<void> => {
    if (!instance.retained) { transition(instance, "disabled"); return; }
    // Repeated requests cannot accumulate waits on an unresolved old operation.
    // Once it settles, an explicit request may join that receipt without replay.
    if (instance.state === "failed" && instance.error && (instance.activation?.state === "pending"
      || instance.deactivation?.state === "pending" || instance.backgroundClose?.state === "pending"
      || instance.cleanups.some(cleanup => cleanup.work?.state === "pending")))
      throw instance.error;
    instance.acceptsContext = false;
    transition(instance, "deactivating");
    const deadline = Date.now() + lifecycleTimeoutMs;
    let preparation: ReturnType<PluginViewRegistry["beginOwnerClose"]> | undefined;
    try {
      const close = views.beginOwnerClose(instance.plugin.manifest.id);
      preparation = close;
      // Join the original activation; a pending/late result never creates a
      // replacement instance or automatically replays any of its effects.
      if (instance.activation?.state === "pending") await wait(instance, instance.activation, deadline, "activate.settlement");
      if (Date.now() >= deadline) throw error(instance, "plugin_lifecycle_timeout", undefined, "prepareClose");
      await wait(instance, invokeRuntimePluginWork(() => close.prepare()), deadline, "prepareClose");
      if (instance.backgroundTransport) {
        instance.backgroundClose ??= invokeRuntimePluginWork(() => instance.backgroundTransport!.closeBackgroundWork());
        await wait(instance, instance.backgroundClose, deadline, "background.settlement");
      }
      // The existing module may release its own handles as part of deactivate.
      // Only this prepared attempt permits that release; timeout closes the
      // window before cancelling it, so a late continuation cannot withdraw UI.
      instance.cleaning = true;
      try {
        const deactivate = instance.plugin.module.deactivate;
        if (instance.activation?.state === "fulfilled" && deactivate) {
          if (Date.now() >= deadline) throw error(instance, "plugin_lifecycle_timeout", undefined, "deactivate");
          instance.deactivation ??= invokeRuntimePluginWork(() => deactivate.call(instance.plugin.module));
          await wait(instance, instance.deactivation, deadline, "deactivate");
        }
        await runCleanups(instance, deadline, false);
        close.commit();
      } finally {
        instance.cleaning = false;
      }
      instance.retained = false;
      transition(instance, "disabled");
    } catch (cause) {
      preparation?.cancel();
      const failure = cause instanceof RuntimePluginWorkbenchError && cause.code === "plugin_lifecycle_timeout"
        ? cause : error(instance, "plugin_deactivation_failed", {cause});
      transition(instance, "failed", failure); throw failure;
    }
  };
  const stopWithDependents = (pluginId: string, visiting = new Set<string>(),
    attempts = new Map<string, Promise<void>>()): Promise<void> => {
    const instance = instances.get(pluginId);
    if (!instance) return Promise.reject(new RuntimePluginWorkbenchError("plugin_unknown_instance", pluginId, "<unknown>"));
    if (visiting.has(pluginId)) return Promise.reject(error(instance, "plugin_deactivation_dependency_cycle"));
    const previous = attempts.get(pluginId); if (previous) return previous;
    const ancestors = new Set(visiting).add(pluginId);
    const pending = (async () => {
      for (const dependent of [...instances.values()].reverse())
        if (dependent.retained && dependent.dependencies.has(pluginId))
          await stopWithDependents(dependent.plugin.manifest.id, ancestors, attempts);
      await stopInstance(instance);
    })();
    attempts.set(pluginId, pending);
    return pending;
  };
  return {
    views,
    getDeferredViews: () => deferredViewsSnapshot,
    getSnapshot: () => snapshot,
    subscribe,
    completeInitialLoad,
    isInitialLoadComplete: () => initialLoadComplete,
    subscribeInitialLoad(listener) {
      initialLoadListeners.add(listener);
      return () => { initialLoadListeners.delete(listener); };
    },
    retainPluginStyles: entryUrl => [...instances.values()].some(instance => instance.retained && instance.plugin.entryUrl === entryUrl),
    attachNavigation(effects) {
      const attached = {effects}; navigation = attached;
      return () => { if (navigation === attached) navigation = undefined; };
    },
    attachDeferredActivator(activator) {
      deferredActivator = activator;
      return () => { if (deferredActivator === activator) deferredActivator = undefined; };
    },
    activate: result => enqueueGlobal(() => apply(result)).finally(completeInitialLoad),
    activateDeferred(result) {
      const manifests = new Map(result.plugins.map(plugin => [plugin.manifest.id, plugin.manifest] as const));
      const seeds = new Set<string>([
        ...result.plugins.map(plugin => plugin.manifest.id),
        ...(result.failures ?? []).map(failure => failure.pluginId),
      ]);
      const scope = seeds.size === 0 ? new Set(["<deferred-empty>"]) : dependencyScope(seeds, result.bindings, manifests);
      return enqueueScoped(scope, () => applyDeferred(result));
    },
    ensureViewActivated: viewId => triggerDeferredPlugins(matchingDeferredPlugins(deferred =>
      deferred.activationEvents.includes(`onView:${viewId}`)
      || (deferred.manifest.contributes?.views?.some(view => view.id === viewId) ?? false))),
    ensureCapabilityActivated: capabilityId => triggerDeferredPlugins(matchingDeferredPlugins(deferred =>
      deferred.activationEvents.includes(`onCapability:${capabilityId}`)
      || deferred.manifest.provides.some(cap => cap.id === capabilityId))),
    ensureSourceRoleActivated: role => triggerDeferredPlugins(matchingDeferredPlugins(deferred =>
      deferred.activationEvents.includes(`onSourceRole:${role}`)
      || (deferred.manifest.contributes?.views?.some(view => view.sourceRole === role) ?? false))),
    ensureSessionKindActivated: kind => triggerDeferredPlugins(matchingDeferredPlugins(deferred =>
      deferred.activationEvents.includes(`onSessionKind:${kind}`))),
    retryDeferredView(viewId) {
      if (disposed) return Promise.reject(new RuntimePluginWorkbenchError("plugin_workbench_disposed", "<deferred>", "<workbench>", undefined, viewId));
      const owner = [...deferredPlugins.entries()].find(([, deferred]) =>
        deferred.manifest.contributes?.views?.some(view => view.id === viewId));
      if (!owner) {
        if (views.getSnapshot().some(view => view.id === viewId)) return Promise.resolve();
        return Promise.reject(new RuntimePluginWorkbenchError("plugin_deferred_view_unknown", "<deferred>", "<deferred>", undefined, viewId));
      }
      const [pluginId] = owner;
      const existing = instances.get(pluginId);
      if (existing?.state === "ready") return Promise.resolve();
      if (existing?.state === "failed" && existing.retained) {
        return Promise.reject(existing.error ?? error(existing, "plugin_lifecycle_timeout"));
      }
      // Clear non-retained failure state across the plugin's dependency closure
      // so the fresh attempt transitions visibly to "activating" and does not
      // trip over stale loadFailures from the previous attempt.
      for (const id of dependencyScope([pluginId])) {
        const dep = instances.get(id);
        if (dep?.state === "failed" && dep.retained) continue;
        if (dep?.state === "failed") instances.delete(id);
        deferredFailures.delete(id);
        loadFailures.delete(id);
      }
      publish();
      return triggerDeferredPlugins([pluginId], true);
    },
    deactivate(pluginId) {
      if (disposed) return Promise.reject(new RuntimePluginWorkbenchError("plugin_workbench_disposed", pluginId, "<workbench>"));
      if (deferredPlugins.has(pluginId) && !instances.has(pluginId) && !pendingDeferredActivations.has(pluginId)) {
        deferredPlugins.delete(pluginId);
        deferredFailures.delete(pluginId);
        loadFailures.delete(pluginId);
        publish();
        return Promise.resolve();
      }
      const current = stopping.get(pluginId); if (current) return current;
      const pending = enqueueScoped(dependentScope([pluginId]), async () => {
        if (deferredPlugins.has(pluginId) && !instances.has(pluginId)) {
          deferredPlugins.delete(pluginId);
          deferredFailures.delete(pluginId);
          loadFailures.delete(pluginId);
          publish();
          return;
        }
        await stopWithDependents(pluginId);
        const removedDeferred = deferredPlugins.delete(pluginId);
        const removedFailure = deferredFailures.delete(pluginId);
        const removedLoad = loadFailures.delete(pluginId);
        if (removedDeferred || removedFailure || removedLoad) publish();
      });
      stopping.set(pluginId, pending);
      void pending.then(() => { stopping.delete(pluginId); }, () => { stopping.delete(pluginId); });
      return pending;
    },
    dispose() {
      if (disposing) return disposing;
      disposed = true;
      disposing = enqueueGlobal(async () => {
        const failures: unknown[] = [];
        const attempts = new Map<string, Promise<void>>();
        for (const instance of [...instances.values()].reverse()) {
          if (!instance.retained) continue;
          try { await stopWithDependents(instance.plugin.manifest.id, new Set(), attempts); } catch (cause) { failures.push(cause); }
        }
        releaseCapabilityChecker();
        releaseReferenceHolders();
        if (failures.length) throw new AggregateError(failures, "Plugin workbench disposal incomplete");
      });
      return disposing;
    },
  };
}
