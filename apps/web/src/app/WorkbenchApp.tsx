import { WorkbenchLayout } from "../core/public/workbench";
import { RetainedSurface, RetainedSurfaceStage } from "../core/public/layout";
import { AgentConversationAdaptersProvider } from "../core/public/agentConversationAdapters";
import { ReadingNotePresentationProvider } from "../core/public/notePresentation";
import {CoreNoteWorkspace, CoreNoteWorkspaceHost} from "../core/public/noteWorkspace";
import type {WorkbenchComposition} from "./workbenchComposition";
import type {DeferredPluginView, RuntimePluginWorkbench} from "./runtime/plugins/runtimePluginWorkbench";
import type {RegisteredPluginView} from "../core/runtime/plugins/viewRegistry";
import {RuntimePluginViewBoundary, RuntimePluginViewDiagnosticCard, type RuntimePluginViewFailure} from "./runtime/plugins/RuntimePluginViewBoundary";
import {useRuntimeWorkspaceAgentRole, type RuntimeWorkspaceAgentFailure, type RuntimeWorkspaceAgentRole} from "./runtime/plugins/runtimeWorkspaceAgentRole";
import {sourceRoleProvider, sourceWorkspaceContribution} from "./runtime/plugins/sourceWorkspaceContribution";
import {workbenchNavigationItems} from "./navigation/workbenchNavigation";
import type {PluginEditorWorkspaceHostProps, PluginViewProps, PluginWorkspaceHostProps} from "@research-assistant/workbench-sdk/activation";

import { ControlHint } from "../core/public/workbench";
import {loadNoteTabs} from "../core/features/notes/workspace/noteTabSession";
import { WorkspaceTabsProvider, WorkspaceTabBar } from "../core/public/workbench";
import { WorkspacePresentationProvider, type WorkspacePresentation } from "../core/public/workbench";
import { useNoteDocumentTabHost } from "../core/features/notes/workspace/useNoteDocumentTabHost";
import { useTextDocuments } from "../core/components/text-editor/useTextDocuments";
import {createPluginManagementGateway} from "../core/services/pluginManagementGateway";
import {desktopCoreCapabilities} from "./coreCapabilities";
import { notify } from "../core/public/feedback";
import { AppWindowToolbar } from "../core/public/workbench";
import { useWorkspaceNavigation, type WorkspaceView, type WorkspaceLocation } from "../core/useWorkspaceNavigation";
import { NotesPreviewControl } from "../core/components/NotesPreviewControl";
import {NoteRecoveryPreviewControl} from "../core/components/NoteRecoveryPreviewControl";
import { PreviewResetControl } from "../core/components/PreviewResetControl";
import { AgentCanvasShell } from "../core/features/agent/AgentCanvasShell";

import { Suspense, createRef, lazy, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { isDesktopRuntime } from "../core/runtime/platformCore";
import { desktopPlatformOperation } from "../core/runtime/desktopTransport";
import { installDesktopZoom } from "../core/runtime/desktopZoom";
import { noteBlockId, notePageId, type NoteLinkTarget, type ReadingNoteSource } from "@research-assistant/core/notes";
import { referenceSourcePath } from "@research-assistant/core/source";

import { getNoteDocumentGateway } from "../core/public/documents";
import { NotesGatewayError } from "@research-assistant/data/notes";
import { AppToaster } from "../core/components/AppToaster";
import { allowsAppTextSelection } from "../core/uiSelectionPolicy";
import { installDesktopLifecycle } from "./desktopLifecycle";
import { getReaderCloseCoordinator } from "../core/public/workbench";
import { useSourceNavigationHost } from "./navigation/useSourceNavigationHost";
import {
  AiProviderSettingsDialogSkeleton,
  DeferredPluginViewSkeleton,
  NotesWorkspaceSkeleton,
  PluginHubWorkspaceSkeleton,
  PluginSessionOwnerSkeleton,
  SettingsWorkspaceSkeleton,
} from "./WorkbenchSkeletons";
import {captureViewNavigationGuard} from "./navigation/viewNavigationGuard";
import type {WorkspaceClosePort as NoteWorkspacePort} from "../core/contracts/workbench";

// Keep the API-management dialog out of the initial renderer graph. The
// dialog is only reachable from Settings, and the Suspense boundary below is
// already the authored loading state for this user action.
const AiProviderSettings = lazy(async () => {
  const module = await import("../core/features/settings/AiProviderSettings");
  return {default: module.AiProviderSettings};
});
// Settings and the reading-note overlay are not needed to mount the initial
// workbench shell. Keep them out of the first renderer dependency graph; both
// remain production components and are loaded immediately when their surface
// is first rendered.
const SettingsWorkspace = lazy(async () => {
  const module = await import("../core/features/settings/SettingsWorkspace");
  return {default: module.SettingsWorkspace};
});
const PluginHubWorkspace = lazy(async () => {
  const module = await import("../core/features/settings/PluginHubWorkspace");
  return {default: module.PluginHubWorkspace};
});
const ReadingNoteFloatingPanel = lazy(async () => {
  const module = await import("./notes/ReadingNoteFloatingPanel");
  return {default: module.ReadingNoteFloatingPanel};
});
interface AiSourceInspectionRequest {readonly source: ReadingNoteSource; readonly resolve: () => void; readonly reject: (reason: Error) => void;}


function SessionOwnerFailurePanel({failure, onRetry}: {
  readonly failure: RuntimeWorkspaceAgentFailure;
  readonly onRetry: () => Promise<void>;
}): React.JSX.Element {
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string>();
  return <RuntimePluginViewDiagnosticCard
    title="此工作区会话初始化失败，原资源已保留。"
    diagnostic={failure.message}
    {...(retryError ? {secondaryDiagnostic: retryError} : {})}
    busy={retrying}
    onRetry={() => {
      if (retrying) return;
      setRetrying(true); setRetryError(undefined);
      void onRetry().catch((reason: unknown) => {
        setRetryError(reason instanceof Error ? reason.message : String(reason));
      }).finally(() => setRetrying(false));
    }}
  />;
}

function DeferredViewFailurePanel({view, onRetry}: {
  readonly view: DeferredPluginView;
  readonly onRetry: () => Promise<void>;
}): React.JSX.Element {
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string>();
  const diagnostic = [view.error?.code ?? "plugin_activation_failed", `pluginId=${view.pluginId}`,
    `viewId=${view.id}`, `cause=${view.error?.message ?? "插件激活失败"}`].join(" · ");
  return <RuntimePluginViewDiagnosticCard
    title={`“${view.title}”视图未能加载，其它工作区不受影响。`}
    diagnostic={diagnostic}
    {...(retryError ? {secondaryDiagnostic: retryError} : {})}
    actionLabel="重试加载"
    busyLabel="正在重试加载…"
    busy={retrying || view.state === "activating"}
    onRetry={() => {
      if (retrying) return;
      setRetrying(true); setRetryError(undefined);
      void onRetry().catch((reason: unknown) => {
        setRetryError(reason instanceof Error ? reason.message : String(reason));
      }).finally(() => setRetrying(false));
    }}
  />;
}

const EMPTY_REGISTERED_VIEWS: readonly RegisteredPluginView[] = Object.freeze([]);
const emptyViews = () => EMPTY_REGISTERED_VIEWS;
const EMPTY_DEFERRED_VIEWS: readonly DeferredPluginView[] = Object.freeze([]);
const emptyDeferredViews = () => EMPTY_DEFERRED_VIEWS;
const noViewSubscription = () => () => undefined;
const EMPTY_PLUGIN_STATUSES: ReturnType<RuntimePluginWorkbench["getSnapshot"]> = Object.freeze([]);
const emptyPluginStatuses = () => EMPTY_PLUGIN_STATUSES;
const initialLoadComplete = () => true;

const RegisteredPluginViewSlot = memo(function RegisteredPluginViewSlot({
  registration,
  active,
  workspace,
  editorWorkspace,
  portRef,
  onFailure,
  onRecover,
}: {
  readonly registration: RegisteredPluginView;
  readonly active: boolean;
  readonly workspace?: PluginWorkspaceHostProps;
  readonly editorWorkspace?: PluginEditorWorkspaceHostProps;
  readonly portRef: RefObject<NoteWorkspacePort | null>;
  readonly onFailure: (registration: RegisteredPluginView, failure: RuntimePluginViewFailure) => void;
  readonly onRecover: (registration: RegisteredPluginView) => void | Promise<void>;
}): React.JSX.Element {
  const viewProps = useMemo<PluginViewProps>(() => ({
    active,
    ...(workspace ? {workspace} : {}),
    ...(editorWorkspace ? {editorWorkspace} : {}),
    ref: portRef,
  }), [active, workspace, editorWorkspace, portRef]);
  return <RuntimePluginViewBoundary registration={registration} viewProps={viewProps} onFailure={onFailure} onRecover={onRecover} />;
});

function AppContent({composition, runtimePlugins, runtimeAgentRole, initialChatOpen = false, initialLocation, pluginManagementOverride, pluginManagementPreview = false}: {readonly composition: WorkbenchComposition; readonly runtimeAgentRole: RuntimeWorkspaceAgentRole; readonly runtimePlugins?: RuntimePluginWorkbench; readonly initialChatOpen?: boolean; readonly initialLocation?: WorkspaceLocation; readonly pluginManagementOverride?: import("../core/features/settings/PluginManagementSettings").PluginManagementViewGateway; readonly pluginManagementPreview?: boolean}): React.JSX.Element {
  // Browser and preview never construct the desktop-only package manager unless explicitly injected for preview.
  const pluginManagement = useMemo(() => pluginManagementOverride ?? (isDesktopRuntime() ? createPluginManagementGateway({
    coreCapabilities: desktopCoreCapabilities, readRuntime: runtimePlugins?.getSnapshot ?? emptyPluginStatuses,
    isInitialLoadComplete: runtimePlugins?.isInitialLoadComplete ?? initialLoadComplete,
    ...(runtimePlugins ? {subscribe: (listener: () => void) => {
      const runtime = runtimePlugins.subscribe(listener);
      const loaded = runtimePlugins.subscribeInitialLoad(listener);
      return () => {runtime(); loaded();};
    }} : {}),
  }) : undefined), [pluginManagementOverride, runtimePlugins]);
  const registeredViews = useSyncExternalStore(runtimePlugins?.views.subscribe ?? noViewSubscription,
    runtimePlugins?.views.getSnapshot ?? emptyViews);
  const deferredViews = useSyncExternalStore(runtimePlugins?.subscribe ?? noViewSubscription,
    runtimePlugins?.getDeferredViews ?? emptyDeferredViews);
  const pluginStatuses = useSyncExternalStore(runtimePlugins?.subscribe ?? noViewSubscription,
    runtimePlugins?.getSnapshot ?? emptyPluginStatuses);
  const libraryContribution = sourceWorkspaceContribution(registeredViews, pluginStatuses, "reader");
  const runtimeLoaded = useSyncExternalStore(runtimePlugins?.subscribeInitialLoad ?? noViewSubscription,
    runtimePlugins?.isInitialLoadComplete ?? initialLoadComplete);
  const presentationBlocked = (registered: RegisteredPluginView): boolean => pluginStatuses.some(status =>
    status.pluginId === registered.pluginId && (status.state === "deactivating" || status.state === "failed"));
  const [failedViews, setFailedViews] = useState<ReadonlySet<RegisteredPluginView>>(() => new Set());
  useEffect(() => {
    setFailedViews(previous => [...previous].every(registered => registeredViews.includes(registered))
      ? previous : new Set([...previous].filter(registered => registeredViews.includes(registered))));
  }, [registeredViews]);
  const NAV_ITEMS = workbenchNavigationItems(composition, registeredViews, deferredViews);
  const availableViews = [...new Set([...registeredViews.map(view => view.id), ...deferredViews.map(view => view.id)]), "plugins" as const, "settings" as const];
  const registeredPorts = useRef(new Map<RegisteredPluginView, ReturnType<typeof createRef<NoteWorkspacePort>>>());
  for (const registered of registeredViews) if (!registeredPorts.current.has(registered)) registeredPorts.current.set(registered, createRef<NoteWorkspacePort>());
  useLayoutEffect(() => {
    for (const registered of registeredPorts.current.keys()) if (!registeredViews.includes(registered)) registeredPorts.current.delete(registered);
  }, [registeredViews]);
  useEffect(() => installDesktopZoom({onError: notify.error}), []);
  const libraryReady = pluginStatuses.some(status => status.pluginId === libraryContribution?.pluginId && status.state === "ready");
  const restore = useMemo(() => {
    if (!libraryContribution) return undefined;
    const homeTabId = libraryContribution.restore?.homeTabId ?? libraryContribution.id;
    const readerRestore = libraryReady ? libraryContribution.restore : undefined;
    return {viewId: libraryContribution.id, ownerKey: libraryContribution.key, homeTabId,
      readActiveTabId: () => readerRestore ? readerRestore.readActiveTabId() : homeTabId};
  }, [libraryContribution, libraryReady]);
  const navigationPluginIds = [...new Set(pluginStatuses.map(status => status.pluginId))].sort();
  const navigation = useWorkspaceNavigation(initialLocation, restore, {availableViews,
    ...(runtimePlugins ? {deferredRestore: !runtimeLoaded} : {}),
    // Every composition keeps its own saved location. A composition that has not
    // saved one yet still restores the earlier shared location.
    persistenceKey: `location:composition:${navigationPluginIds.join(",") || "core"}`});
  const textNavigation = useRef<((owner: WorkspaceView, destination: string | undefined, ready: () => void, presentation?: WorkspacePresentation, cancelled?: () => void) => boolean) | undefined>(undefined);
  const textDocuments = useTextDocuments(navigation.view, (owner, ready, cancelled) => textNavigation.current?.(owner, undefined, ready, undefined, cancelled) ?? false);
  const [hasVisitedNotes, setHasVisitedNotes] = useState(() => navigation.view === "notes" || loadNoteTabs().length > 0);
  const [hasVisitedSettings, setHasVisitedSettings] = useState(navigation.view === "settings");
  const [hasVisitedPlugins, setHasVisitedPlugins] = useState(navigation.view === "plugins");
  const [pluginSettingsRequest, setPluginSettingsRequest] = useState<{readonly pluginId: string; readonly token: number}>();
  const notesWorkspace = useRef<NoteWorkspacePort>(null);
  // One generation per navigation request: a newer request aborts the pending
  // leave preparation of the previous one instead of queueing behind it.
  const navigationGeneration = useRef<AbortController | undefined>(undefined);
  const beginNavigation = useCallback((external?: AbortSignal): AbortSignal => {
    navigationGeneration.current?.abort(new Error("workspace_navigation_superseded"));
    const generation = new AbortController();
    navigationGeneration.current = generation;
    if (external?.aborted) generation.abort(external.reason);
    else external?.addEventListener("abort", () => generation.abort(external.reason), {once: true});
    return generation.signal;
  }, []);
  const { view, workspaceView } = navigation;
  const currentLocation = useRef(navigation.location); currentLocation.current = navigation.location;
  const navigationRequest = useRef(0);
  const [isEditorFocused, setIsEditorFocused] = useState(false);
  const [windowTabHost, setWindowTabHost] = useState<HTMLDivElement | null>(null);
  const editorOperation = useRef(false);
  const [editorBusy, setEditorBusy] = useState(false);
  const onEditorOperationBusyChange = useCallback((busy: boolean) => {
    editorOperation.current = busy; setEditorBusy(busy);
  }, []);
  useEffect(() => {
    // Start fetching the deferred editor after the first paint. This keeps the
    // initial graph small while overlapping the first Note open with Core/UI
    // startup instead of making the first editor action pay the full request.
    const timer = window.setTimeout(() => {void import("../core/features/notes/workspace/CoreNoteWorkspace");}, 0);
    return () => window.clearTimeout(timer);
  }, []);
  const chooseView = useCallback((next: WorkspaceView, destination?: string, ready?: () => void, presentation: WorkspacePresentation = "workspace", cancelled?: () => void, signal?: AbortSignal): boolean => {
    if (signal?.aborted) { cancelled?.(); return false; }
    if (next !== "notes" && !availableViews.includes(next)
      && !runtimePlugins?.views.getSnapshot().some(view => view.id === next)
      && !runtimePlugins?.getDeferredViews().some(view => view.id === next)) { notify.error(`plugin_unavailable：当前装配未提供 ${next} 工作区。原资源和恢复状态已保留。`); cancelled?.(); return false; }
    if (editorOperation.current && next !== "writing") {
      notify.error("稿件提案操作尚未结束，请完成后再切换工作区。"); return false;
    }
    if (runtimePlugins?.getDeferredViews().some(deferred => deferred.id === next && deferred.state === "pending")) {
      void runtimePlugins.ensureViewActivated(next);
    }
    const generation = beginNavigation(signal);
    const sequence = ++navigationRequest.current, origin = currentLocation.current;
    const targetIsCurrent = captureViewNavigationGuard({view: next, presentation,
      ...(runtimePlugins ? {registry: runtimePlugins.views, deferred: runtimePlugins.getDeferredViews} : {})});
    const proceed = () => {
      // Same-view tab sync (library/notes reconciliation) replaces the location
      // object while leaving; only a change of view supersedes this request.
      if (generation.aborted || sequence !== navigationRequest.current || currentLocation.current.view !== origin.view || !targetIsCurrent()
        || (editorOperation.current && next !== "writing")) { cancelled?.(); return; }
      if (next === "notes") setHasVisitedNotes(true);
      if (next === "plugins") setHasVisitedPlugins(true);
      if (next === "settings") setHasVisitedSettings(true);
      textDocuments.deactivate();
      textDocuments.forgetOwner(next);
      navigation.navigate(next, destination, presentation);
      ready?.();
    };
    // Switching views only hides the origin. Its boundaries get a bounded,
    // scoped leave; hidden views and floating windows are never consulted.
    if (origin.view !== next) {
      void getReaderCloseCoordinator().leaveView(origin.view, {signal: generation}).then(left => { if (left) proceed(); else cancelled?.(); })
        .catch((reason: unknown) => { cancelled?.(); notify.error(reason instanceof Error ? reason.message : String(reason)); });
    } else proceed();
    return true;
  }, [navigation.navigate, textDocuments.deactivate, textDocuments.forgetOwner, composition, runtimePlugins, registeredViews, deferredViews, beginNavigation]);
  useEffect(() => {
    if (deferredViews.some(deferred => deferred.id === view && deferred.state === "pending") && !registeredViews.some(registered => registered.id === view)) {
      void runtimePlugins?.ensureViewActivated(view);
    }
  }, [view, deferredViews, registeredViews, runtimePlugins]);
  textNavigation.current = chooseView;
  useLayoutEffect(() => runtimePlugins?.attachNavigation({
    open: (registered, signal) => new Promise<void>((resolve, reject) => {
      const cancelled = () => {
        signal?.removeEventListener("abort", cancelled);
        reject(signal?.reason ?? new Error(`plugin_navigation_cancelled: ${registered.pluginId} / ${registered.id}`));
      };
      const opened = () => { signal?.removeEventListener("abort", cancelled); resolve(); };
      signal?.addEventListener("abort", cancelled, {once: true});
      if (!chooseView(registered.id, undefined, opened, "workspace", cancelled, signal)) cancelled();
    }),
    prepareClose: async (registered, signal) => {
      const current = () => !signal?.aborted && runtimePlugins?.views.getSnapshot().includes(registered) === true;
      if (!current()) return false;
      if (registered.sessionOwner || (registered.editor && registered === runtimeAgentRole.registration)) {
        const binding = runtimeAgentRole.readBinding(registered);
        // An explicit owner is not mounted until activation is ready. If the
        // activation itself fails, there is no owner or document to prepare.
        const neverMounted = registered.sessionOwner && !binding && runtimePlugins?.getSnapshot()
          .some(status => status.pluginId === registered.pluginId && status.state === "activating");
        if (!binding && !neverMounted) return false;
        if (binding && (!await binding.prepareClose() || !current())) return false;
      }
      const port = registeredPorts.current.get(registered)?.current;
      if (port && !await port.prepareClose(true)) return false;
      if (!current()) return false;
      // Stopping a plugin prepares only the boundaries that plugin owns.
      if (!await getReaderCloseCoordinator().prepareScope({kind: "plugin", pluginId: registered.pluginId}, signal ? {signal} : {})) return false;
      // Preparation never changes navigation or drops a ref. The registry
      // publishes final removal; existing navigation reconciliation handles it.
      return current();
    },
  }), [runtimePlugins, chooseView, runtimeAgentRole.readBinding, runtimeAgentRole.registration]);
  const failedView = useCallback((registered: RegisteredPluginView) => {
    if (!runtimePlugins?.views.getSnapshot().includes(registered)) return;
    setFailedViews(previous => previous.has(registered) ? previous : new Set([...previous, registered]));
  }, [runtimePlugins]);
  const chooseViewRef = useRef(chooseView);
  chooseViewRef.current = chooseView;
  const recoverView = useCallback(async (registered: RegisteredPluginView): Promise<void> => {
    const current = () => runtimePlugins?.views.getSnapshot().includes(registered) === true
      && runtimePlugins.getSnapshot().some(status => status.pluginId === registered.pluginId && status.state === "ready");
    const unavailable = () => new Error(`plugin_view_recovery_unavailable: ${registered.pluginId} / ${registered.id}`);
    if (!current()) throw unavailable();
    if (!await getReaderCloseCoordinator().prepareScope({kind: "view", viewId: registered.id}))
      throw new Error(`plugin_view_recovery_blocked: ${registered.pluginId} / ${registered.id}`);
    if (!current()) throw unavailable();
    await new Promise<void>((resolve, reject) => {
      const cancelled = () => reject(new Error(`plugin_navigation_cancelled: ${registered.pluginId} / ${registered.id}`));
      if (!chooseViewRef.current(registered.id, undefined, resolve, "workspace", cancelled)) cancelled();
    });
    if (!current()) throw unavailable();
    setFailedViews(previous => new Set([...previous].filter(view => view !== registered)));
  }, [runtimePlugins]);
  const [readingSource, setReadingSource] = useState<ReadingNoteSource>();
  const readingSourceSequence = useRef(0);
  const readingSourceOwner = useRef<object | undefined>(undefined);
  const pendingEvidencePreparation = useRef<{
    readonly owner: RegisteredPluginView; readonly reject: (reason: Error) => void;
  } | undefined>(undefined);
  const pendingEvidenceNavigation = useRef<{
    readonly resolve: () => void; readonly reject: (reason: Error) => void;
    readonly token: number;
  } | undefined>(undefined);
  function showReadingSource(source: ReadingNoteSource): void {
    pendingEvidenceNavigation.current?.reject(new Error("已由新的来源定位请求取代"));
    pendingEvidenceNavigation.current = undefined;
    readingSourceOwner.current = sourceRoleProvider(composition, runtimePlugins?.views.getSnapshot() ?? [], runtimePlugins?.getSnapshot() ?? [], "reader");
    readingSourceSequence.current++; setReadingSource(source);
  }
  const librarySourceOwner = sourceRoleProvider(composition, registeredViews, pluginStatuses, "reader");
  useEffect(() => {
    const preparing = pendingEvidencePreparation.current;
    if (preparing && preparing.owner !== librarySourceOwner) {
      pendingEvidencePreparation.current = undefined;
      preparing.reject(new Error("plugin_unavailable：文献管理插件已停止；来源与原资源已保留。"));
    }
    const pending = pendingEvidenceNavigation.current;
    if (!readingSourceOwner.current || readingSourceOwner.current === librarySourceOwner) return;
    pendingEvidenceNavigation.current = undefined; readingSourceSequence.current++;
    pending?.reject(new Error("plugin_unavailable：文献管理插件已停止；来源与原资源已保留。"));
    readingSourceOwner.current = undefined;
    setReadingSource(undefined);
  }, [librarySourceOwner]);
  useEffect(() => () => {pendingEvidencePreparation.current?.reject(new Error("来源导航界面已关闭")); pendingEvidencePreparation.current = undefined; pendingEvidenceNavigation.current?.reject(new Error("来源导航界面已关闭")); readingSourceSequence.current++;}, []);
  const noteNavigationSequence = useRef(0);
  const [openNoteRequestKey, setOpenNoteRequestKey] = useState(0);
  const [pinnedNotePageId, setPinnedNotePageId] = useState<string>();
  const researchTargetRole = (kind: string): "reader" | "editor" | undefined =>
    kind === "note_page" || kind === "reading_note" || kind === "claim" ? undefined
      : referenceSourcePath(kind, "target").startsWith("source://writings/") || kind === "project" || kind === "workspace" ? "editor" : "reader";
  const [openResearchTarget, setOpenResearchTarget] = useState<{ readonly role: "reader" | "editor"; readonly id: string }>();
  const selectResearchTarget = useCallback((target: NoteLinkTarget) => {
    const role = researchTargetRole(target.kind);
    if (role) setOpenResearchTarget({ role, id: target.id });
  }, []);
  const sourceNavigation = useSourceNavigationHost({composition, chooseView, research: selectResearchTarget, pdf: showReadingSource,
     domainProvider: role => sourceRoleProvider(composition, registeredViews, pluginStatuses, role,
      runtimeAgentRole.binding ? runtimeAgentRole.registration : undefined),
    ...(libraryContribution?.sourceActions ? {sourceActions: libraryContribution.sourceActions} : {}),
    projectWorkspace: pluginId => [...registeredViews, ...(runtimePlugins?.views.getSnapshot() ?? [])].find(view => view.pluginId === pluginId)?.id,
    ensureCapabilityActivated: capabilityId => runtimePlugins?.ensureCapabilityActivated(capabilityId) ?? Promise.resolve(),
    note: () => { setOpenNoteRequestKey(key => key + 1); } });
  useNoteDocumentTabHost({ chooseView, openPage: id => { setPinnedNotePageId(id); setOpenNoteRequestKey(key => key + 1); } });
  const [apiSettingsOpen, setApiSettingsOpen] = useState(false);
  const apiSettingsReturnFocus = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    let uninstall: (() => void) | undefined;
    let active = true;
    void installDesktopLifecycle({ onError: notify.error }).then((cleanup) => {
      if (active) uninstall = cleanup;
      else cleanup();
    }).catch((reason: unknown) => {
      if (active) notify.error(`初始化桌面关闭控制失败：${reason instanceof Error ? reason.message : String(reason)}`);
    });
    return () => {
      active = false;
      uninstall?.();
    };
  }, []);

  useEffect(() => {
    const suppressNativeContextMenu = (event: MouseEvent): void => event.preventDefault();
    const suppressChromeTextSelection = (event: Event): void => {
      if (!allowsAppTextSelection(event.target)) event.preventDefault();
    };
    document.addEventListener("contextmenu", suppressNativeContextMenu);
    document.addEventListener("selectstart", suppressChromeTextSelection);
    return () => {
      document.removeEventListener("contextmenu", suppressNativeContextMenu);
      document.removeEventListener("selectstart", suppressChromeTextSelection);
    };
  }, []);

  useEffect(() => {
    const currentOwner = () => sourceRoleProvider(composition, runtimePlugins?.views.getSnapshot() ?? [], runtimePlugins?.getSnapshot() ?? [], "reader");
    const inspectReadingSource = (event: Event): void => {
      const request = (event as CustomEvent<AiSourceInspectionRequest>).detail;
      event.preventDefault();
      pendingEvidencePreparation.current?.reject(new Error("已由新的来源定位请求取代"));
      pendingEvidencePreparation.current = undefined;
      const runWithOwner = (owner: RegisteredPluginView | undefined): void => {
        if (!owner) {request.reject(new Error("plugin_unavailable：文献管理插件未就绪；来源与原资源已保留。")); return;}
        const preparing = {owner, reject: request.reject};
        pendingEvidencePreparation.current = preparing;
        const cancelled = () => {
          if (pendingEvidencePreparation.current !== preparing) return;
          pendingEvidencePreparation.current = undefined;
          request.reject(new Error("当前操作尚未结束，无法打开来源"));
        };
        const ready = () => {
          if (pendingEvidencePreparation.current !== preparing) return;
          pendingEvidencePreparation.current = undefined;
          if (currentOwner() !== owner) {request.reject(new Error("plugin_unavailable：文献管理插件已停止；来源与原资源已保留。")); return;}
          showReadingSource(request.source);
          pendingEvidenceNavigation.current = {...request, token: readingSourceSequence.current};
        };
        if (!chooseView(owner.id, undefined, ready, "workspace", cancelled)) cancelled();
      };
      const immediate = currentOwner();
      if (immediate) { runWithOwner(immediate); return; }
      if (runtimePlugins?.getDeferredViews().some(view => view.sourceRole === "reader")) {
        void runtimePlugins.ensureSourceRoleActivated("reader").then(() => runWithOwner(currentOwner()), () => runWithOwner(undefined));
        return;
      }
      runWithOwner(undefined);
    };
    const openReadingSource = (event: Event): void => {
      const source = (event as CustomEvent<ReadingNoteSource>).detail;
      const runWithOwner = (owner: RegisteredPluginView | undefined): void => {
        if (!owner) {notify.error("文献管理插件未就绪，无法打开来源"); return;}
        chooseView(owner.id, undefined, () => {if (currentOwner() === owner) showReadingSource(source);});
      };
      const immediate = currentOwner();
      if (immediate) { runWithOwner(immediate); return; }
      if (runtimePlugins?.getDeferredViews().some(view => view.sourceRole === "reader")) {
        void runtimePlugins.ensureSourceRoleActivated("reader").then(() => runWithOwner(currentOwner()), () => runWithOwner(undefined));
        return;
      }
      runWithOwner(undefined);
    };
    window.addEventListener("research-assistant:open-reading-source", openReadingSource);
    window.addEventListener("research-assistant:inspect-reading-source", inspectReadingSource);
    return () => {
      window.removeEventListener("research-assistant:open-reading-source", openReadingSource);
      window.removeEventListener("research-assistant:inspect-reading-source", inspectReadingSource);
    };
  }, [chooseView, composition, runtimePlugins]);

  useEffect(() => {
    const openTarget = (event: Event): void => {
      const target = (event as CustomEvent<NoteLinkTarget>).detail;
      const role = researchTargetRole(target.kind);
      if (!role) return;
      if (role === "reader") {
        const currentOwner = () => sourceRoleProvider(composition, runtimePlugins?.views.getSnapshot() ?? [], runtimePlugins?.getSnapshot() ?? [], "reader");
        const runWithOwner = (owner: RegisteredPluginView | undefined): void => {
          if (!owner) {notify.error("文献管理插件未就绪，无法打开来源"); return;}
          chooseView(owner.id, undefined, () => {if (currentOwner() === owner) setOpenResearchTarget({ role, id: target.id });});
        };
        const immediate = currentOwner();
        if (immediate) { runWithOwner(immediate); return; }
        if (runtimePlugins?.getDeferredViews().some(view => view.sourceRole === "reader")) {
          void runtimePlugins.ensureSourceRoleActivated("reader").then(() => runWithOwner(currentOwner()), () => runWithOwner(undefined));
          return;
        }
        runWithOwner(undefined);
      } else {
        if (!chooseView("writing")) return;
        setOpenResearchTarget({ role, id: target.id });
      }
    };
    window.addEventListener("research-assistant:open-research-target", openTarget);
    return () => window.removeEventListener("research-assistant:open-research-target", openTarget);
  }, [chooseView, composition, runtimePlugins]);

  useEffect(() => {
    const openNotes = (): void => {chooseView("notes");};
    window.addEventListener("research-assistant:open-notes", openNotes);
    return () => window.removeEventListener("research-assistant:open-notes", openNotes);
  }, [chooseView]);

  useEffect(() => {
    const openNote = (event: Event): void => {
      const detail = (event as CustomEvent<string | { readonly targetId: string; readonly workspace?: boolean; readonly pinned?: boolean; readonly onOpened?: () => void }>).detail;
      const id = typeof detail === "string" ? detail : detail.targetId;
      if (!id) return;
      const sequence = ++noteNavigationSequence.current;
      const openOrdinaryPage = (): void => {
        if (sequence !== noteNavigationSequence.current) return;
        chooseView("notes", id, () => {
          if (typeof detail !== "string") { if (detail.pinned) setPinnedNotePageId(id); detail.onOpened?.(); }
          setOpenNoteRequestKey(sequence);
        });
      };
      if (typeof detail !== "string" && detail.workspace) { openOrdinaryPage(); return; }
      void getNoteDocumentGateway().getReadingNote(noteBlockId(id)).then(source => {
        if (sequence !== noteNavigationSequence.current) return;
        // note_page references identify canonical pages; a colliding legacy
        // reading alias must never shadow an independent ordinary page.
        if (source.pageId === id) window.dispatchEvent(new CustomEvent("research-assistant:open-reading-note", { detail: source.id }));
        else openOrdinaryPage();
      }).catch((reason: unknown) => {
        if (sequence !== noteNavigationSequence.current) return;
        if (reason instanceof NotesGatewayError && reason.code === "not_found") {
          openOrdinaryPage();
        } else notify.error(reason instanceof Error ? reason.message : String(reason));
      });
    };
    window.addEventListener("research-assistant:open-note-page", openNote);
    const openPluginsShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "x") {
        event.preventDefault();
        chooseView("plugins");
      }
    };
    window.addEventListener("keydown", openPluginsShortcut);
    return () => {
      window.removeEventListener("research-assistant:open-note-page", openNote);
      window.removeEventListener("keydown", openPluginsShortcut);
      noteNavigationSequence.current++;
    };
  }, [chooseView]);

  async function navigateHistory(direction: "back" | "forward"): Promise<void> {
    const next = direction === "back" ? navigation.previous : navigation.next;
    if (next === undefined || (editorOperation.current && next !== "writing")) return;
    const generation = beginNavigation();
    const sequence = ++navigationRequest.current, origin = currentLocation.current;
    if (origin.view !== next && !await getReaderCloseCoordinator().leaveView(origin.view, {signal: generation})) return;
    if (generation.aborted || sequence !== navigationRequest.current || currentLocation.current.view !== origin.view
      || (editorOperation.current && next !== "writing")) return;
    if (next === "notes") setHasVisitedNotes(true);
    if (next === "plugins") setHasVisitedPlugins(true);
    if (next === "settings") setHasVisitedSettings(true);
    textDocuments.deactivate();
    navigation[direction]();
  }
  const navigateHistoryRef = useRef(navigateHistory);
  navigateHistoryRef.current = navigateHistory;
  const handleNavigateBack = useCallback(() => {
    void navigateHistoryRef.current("back");
  }, []);
  const handleNavigateForward = useCallback(() => {
    void navigateHistoryRef.current("forward");
  }, []);
  const handleChooseWritingContext = useCallback(() => {
    chooseViewRef.current("writing");
  }, []);

  const handleRestartApp = useCallback(async () => {
    if (!isDesktopRuntime()) {
      window.location.reload();
      return;
    }
    await desktopPlatformOperation(async platform => {
      if (!platform.process?.relaunch) {
        throw new Error("当前桌面端版本不支持自动重启，请手动重新打开应用。");
      }
      await platform.process.relaunch();
    });
  }, []);

  const handleOpenPluginSettings = useCallback((pluginId: string) => {
    setPluginSettingsRequest({pluginId, token: Date.now()});
    chooseViewRef.current("settings");
  }, []);

  const handleOpenPluginHub = useCallback(() => {
    chooseViewRef.current("plugins");
  }, []);

  const handleOpenApiSettings = useCallback((trigger: HTMLButtonElement | null) => {
    apiSettingsReturnFocus.current = trigger;
    setApiSettingsOpen(true);
  }, []);

  function closeApiSettings(): void {
    setApiSettingsOpen(false);
    window.setTimeout(() => apiSettingsReturnFocus.current?.focus(), 0);
  }

  function finishReadingSourceNavigation(opened: boolean, token: number): void {
    if (token !== readingSourceSequence.current) return;
    readingSourceSequence.current++;
    readingSourceOwner.current = undefined;
    setReadingSource(undefined);
    const pending = pendingEvidenceNavigation.current;
    pendingEvidenceNavigation.current = undefined;
    if (pending === undefined || pending.token !== token) return;
    if (opened) pending.resolve();
    else pending.reject(new Error("候选引用的附件版本已不可用；未记录来源核对"));
  }

  const hostCallbackDeps = useRef({
    composition,
    runtimePlugins,
    libraryContribution,
    visitLibraryTab: navigation.visitLibraryTab,
    reconcileLibrary: navigation.reconcileLibrary,
  });
  hostCallbackDeps.current = {
    composition,
    runtimePlugins,
    libraryContribution,
    visitLibraryTab: navigation.visitLibraryTab,
    reconcileLibrary: navigation.reconcileLibrary,
  };
  const onLibraryNavigateTab = useCallback((id: string) => {
    const {
      composition: currentComposition,
      runtimePlugins: currentRuntimePlugins,
      libraryContribution: currentLibrary,
      visitLibraryTab,
    } = hostCallbackDeps.current;
    if (
      currentLibrary
      && sourceRoleProvider(
        currentComposition,
        currentRuntimePlugins?.views.getSnapshot() ?? [],
        currentRuntimePlugins?.getSnapshot() ?? [],
        "reader",
      ) === currentLibrary
    ) {
      visitLibraryTab(id);
    }
  }, []);
  const onLibrarySessionsChanged = useCallback((ids: readonly string[], active: string) => {
    const {
      runtimePlugins: currentRuntimePlugins,
      libraryContribution: currentLibrary,
      reconcileLibrary,
    } = hostCallbackDeps.current;
    if (
      currentLibrary
      && sourceWorkspaceContribution(
        currentRuntimePlugins?.views.getSnapshot() ?? [],
        currentRuntimePlugins?.getSnapshot() ?? [],
        "reader",
      ) === currentLibrary
    ) {
      reconcileLibrary(ids, active);
    }
  }, []);
  const finishResearchTarget = useCallback(() => setOpenResearchTarget(undefined), []);
  const readingSourceToken = readingSourceSequence.current;
  const finishReadingSource = useCallback(
    (opened: boolean) => finishReadingSourceNavigation(opened, readingSourceToken),
    [readingSourceToken],
  );
  const libraryNavigationTabId = navigation.location.view === libraryContribution?.id ? navigation.location.tabId : undefined;
  const libraryOpenItemId = openResearchTarget?.role === "reader" ? openResearchTarget.id : undefined;
  const libraryHost = useMemo<PluginWorkspaceHostProps>(() => ({
    navigationTabId: libraryNavigationTabId,
    onNavigateTab: onLibraryNavigateTab,
    onSessionsChanged: onLibrarySessionsChanged,
    tabHost: windowTabHost,
    project: undefined,
    openSource: readingSource,
    onSourceOpened: finishReadingSource,
    openItemId: libraryOpenItemId,
    onItemOpened: finishResearchTarget,
  }), [
    libraryNavigationTabId,
    onLibraryNavigateTab,
    onLibrarySessionsChanged,
    windowTabHost,
    readingSource,
    finishReadingSource,
    libraryOpenItemId,
    finishResearchTarget,
  ]);
  const editorTargetId = openResearchTarget?.role === "editor" ? openResearchTarget.id : undefined;
  const activeEditorHost = useMemo<PluginEditorWorkspaceHostProps>(() => ({
    tabHost: windowTabHost,
    tabsActive: true,
    onOperationBusyChange: onEditorOperationBusyChange,
    onFocusModeChange: setIsEditorFocused,
    onTargetOpened: finishResearchTarget,
    openTargetId: editorTargetId,
    sourceNavigation: sourceNavigation.writing,
  }), [
    windowTabHost,
    onEditorOperationBusyChange,
    finishResearchTarget,
    editorTargetId,
    sourceNavigation.writing,
  ]);
  const inactiveEditorHost = useMemo<PluginEditorWorkspaceHostProps>(() => ({
    ...activeEditorHost,
    tabsActive: false,
  }), [activeEditorHost]);
  const notesInitialPageId = useMemo(
    () => (navigation.notePageId ? notePageId(navigation.notePageId) : undefined),
    [navigation.notePageId],
  );
  const pinnedNoteId = useMemo(
    () => (pinnedNotePageId ? notePageId(pinnedNotePageId) : undefined),
    [pinnedNotePageId],
  );
  const notesActive = view === "notes" && textDocuments.activeId === undefined;
  const withCoreNoteHost = (content: ReactNode) => runtimePlugins ? <Suspense fallback={content}><CoreNoteWorkspaceHost embedded={false}
    active={notesActive} ref={notesWorkspace}
    onHome={navigation.visitNotesHome} onNavigatePage={navigation.visitNotePage} onClosePage={navigation.reconcileNotes}
    {...(notesInitialPageId ? {initialPageId: notesInitialPageId} : {})}
    {...(pinnedNoteId ? {pinnedPageId: pinnedNoteId} : {})}
    openRequestKey={openNoteRequestKey} sourceNavigation={sourceNavigation.note}>{content}</CoreNoteWorkspaceHost></Suspense> : content;

  const toolbarTabs = useMemo(
    () => <WorkspaceTabBar owner={view} homeOwner={workspaceView} textActive={textDocuments.activeId !== undefined} navigate={chooseView} />,
    [view, workspaceView, textDocuments.activeId, chooseView],
  );

  const navigationButton = (item: (typeof NAV_ITEMS)[number]) => <ControlHint content={item.label} key={item.id} placement="right"><button
    className={workspaceView === item.id ? "nav-item active" : "nav-item"}
    aria-label={item.label}
    aria-current={workspaceView === item.id ? "page" : undefined}
    disabled={editorBusy && item.id !== "writing"}
    onClick={() => { chooseView(item.id, undefined, textDocuments.restoreOwner(item.id)); }}
    type="button"
  ><span aria-hidden="true">{item.icon}</span></button></ControlHint>;
  return (
    <>
      <AppToaster />
    <AgentCanvasShell independent defaultOpen={initialChatOpen} topInset={36} onChooseContext={handleChooseWritingContext}>
      <WorkbenchLayout editorFocused={workspaceView === "writing" && isEditorFocused}
        toolbar={<AppWindowToolbar
        onTabHostChange={setWindowTabHost}
        tabHostActive
        tabs={toolbarTabs}
        canGoBack={navigation.previous !== undefined && (!editorBusy || navigation.previous === "writing")}
        canGoForward={navigation.next !== undefined && (!editorBusy || navigation.next === "writing")}
        onBack={handleNavigateBack} onForward={handleNavigateForward}
      />}
        navigation={NAV_ITEMS.filter(item => item.id !== "settings" && item.id !== "plugins").map(navigationButton)}
        endNavigation={NAV_ITEMS.filter(item => item.id === "plugins" || item.id === "settings").map(navigationButton)}>
        {sourceNavigation.resourceDialog}
      <WorkspacePresentationProvider value={navigation.location.presentation ?? "workspace"}>{withCoreNoteHost(<RetainedSurfaceStage as="main" className={`main-area${view === "library" ? " library-main-area" : view === "writing" ? " editor-main-area" : view === "notes" ? " notes-main-area" : view === "plugins" || registeredViews.some(registered => registered.id === view) ? " registered-main-area" : " settings-main-area"}`}>
        {pluginStatuses.filter(status => (status.state === "deactivating" || status.state === "failed")
          && registeredViews.some(registered => registered.pluginId === status.pluginId && registered.id === view)).map(status =>
          <section className="inline-error" role={status.state === "failed" ? "alert" : "status"} key={status.pluginId}>
            <p>{status.state === "deactivating" ? "正在停用管理视图，Core 文档和后台工作继续保留。" : "此管理视图未能安全停用，原资源已保留。"}</p>
            {status.error && <p>{status.error.message}</p>}
          </section>)}
        {!registeredViews.some(registered => registered.id === "notes" && !presentationBlocked(registered) && !failedViews.has(registered)) && (view === "notes" || hasVisitedNotes) && (
          <RetainedSurface className="notes-workspace-host" active={notesActive}>
          <Suspense fallback={<NotesWorkspaceSkeleton />}>
            <CoreNoteWorkspace embedded={false} active={notesActive} ref={notesWorkspace} onHome={navigation.visitNotesHome} onNavigatePage={navigation.visitNotePage} onClosePage={navigation.reconcileNotes} {...(notesInitialPageId ? {initialPageId: notesInitialPageId} : {})} openRequestKey={openNoteRequestKey} sourceNavigation={sourceNavigation.note}/>
          </Suspense>
          </RetainedSurface>
        )}

        {registeredViews.map(registered => {
          const blocked = presentationBlocked(registered);
          const active = view === registered.id && textDocuments.activeId === undefined && !blocked;
          const Scope = runtimeAgentRole.readBinding(registered)?.Scope;
          const ownerFailure = runtimeAgentRole.readFailure(registered);
          const content = <RegisteredPluginViewSlot
            registration={registered}
            active={active}
            {...(registered === libraryContribution ? {workspace: libraryHost} : {})}
            {...(registered.editor ? {editorWorkspace: active ? activeEditorHost : inactiveEditorHost} : {})}
            portRef={registeredPorts.current.get(registered)!}
            onFailure={failedView}
            onRecover={recoverView}
          />;
          return <RetainedSurface className="registered-workspace-host" key={registered.key}
            data-view-failed={failedViews.has(registered) || ownerFailure !== undefined || undefined}
            active={active} inert={blocked}>
            {registered.editor || registered.sessionOwner
              ? Scope ? <Scope>{content}</Scope>
                : ownerFailure ? <SessionOwnerFailurePanel failure={ownerFailure} onRetry={() => runtimeAgentRole.retry(registered)} />
                : <PluginSessionOwnerSkeleton editor={Boolean(registered.editor)} />
              : content}
          </RetainedSurface>;
        })}
        {(() => {
          if (view === "notes" || textDocuments.activeId !== undefined || registeredViews.some(registered => registered.id === view)) return null;
          const pendingDeferred = deferredViews.find(deferred => deferred.id === view);
          if (!pendingDeferred) return null;
          return <RetainedSurface className="registered-workspace-host" key={pendingDeferred.key}
            data-view-failed={pendingDeferred.state === "failed" || undefined} active>
            {pendingDeferred.state === "failed" && runtimePlugins
              ? <DeferredViewFailurePanel view={pendingDeferred} onRetry={() => runtimePlugins.retryDeferredView(pendingDeferred.id)} />
              : <DeferredPluginViewSkeleton view={pendingDeferred} />}
          </RetainedSurface>;
        })()}

        {textDocuments.surface}
        {(view === "plugins" || hasVisitedPlugins) && <RetainedSurface className="settings-workspace-host" active={view === "plugins" && textDocuments.activeId === undefined}>
          <Suspense fallback={<PluginHubWorkspaceSkeleton />}>
            <PluginHubWorkspace
              {...(pluginManagement ? {gateway: pluginManagement} : {})}
              active={view === "plugins" && textDocuments.activeId === undefined}
              preview={pluginManagementPreview}
              {...(!pluginManagementPreview ? {onRestart: handleRestartApp} : {})}
              onOpenPluginSettings={handleOpenPluginSettings}
            />
          </Suspense>
        </RetainedSurface>}
        {(view === "settings" || hasVisitedSettings) && <RetainedSurface className="settings-workspace-host" active={view === "settings" && textDocuments.activeId === undefined}>
          <Suspense fallback={<SettingsWorkspaceSkeleton />}>
            <SettingsWorkspace
              {...(pluginManagement ? {pluginManagement} : {})}
              {...(pluginSettingsRequest ? {pluginSettingsRequest} : {})}
              active={view === "settings" && textDocuments.activeId === undefined}
              browserCaptureAvailable={libraryReady}
              onOpenPluginHub={handleOpenPluginHub}
              onOpenApiSettings={handleOpenApiSettings}
            />
          </Suspense>
        </RetainedSurface>}
      </RetainedSurfaceStage>)}</WorkspacePresentationProvider>
      </WorkbenchLayout>
      <Suspense fallback={null}><ReadingNoteFloatingPanel /></Suspense>
      </AgentCanvasShell>
      <PreviewResetControl />
      <NotesPreviewControl />
      <NoteRecoveryPreviewControl />
      {apiSettingsOpen && (
        <Suspense fallback={<AiProviderSettingsDialogSkeleton />}>
          <AiProviderSettings onClose={closeApiSettings} />
        </Suspense>
      )}
    </>
  );
}

export function WorkbenchApp({composition, ...props}: {readonly composition: WorkbenchComposition; readonly runtimePlugins?: RuntimePluginWorkbench; readonly initialChatOpen?: boolean; readonly initialLocation?: WorkspaceLocation; readonly pluginManagementOverride?: import("../core/features/settings/PluginManagementSettings").PluginManagementViewGateway; readonly pluginManagementPreview?: boolean}): React.JSX.Element {
  const views = useSyncExternalStore(props.runtimePlugins?.views.subscribe ?? noViewSubscription, props.runtimePlugins?.views.getSnapshot ?? emptyViews);
  const statuses = useSyncExternalStore(props.runtimePlugins?.subscribe ?? noViewSubscription, props.runtimePlugins?.getSnapshot ?? emptyPluginStatuses);
  const runtimeAgentRole = useRuntimeWorkspaceAgentRole(props.runtimePlugins, views, statuses);
  const WorkspaceSession = runtimeAgentRole.Session as React.ComponentType<import("../core/features/agent/context/AgentConversationAdapters").AgentDomainSessionProps> | undefined;
  const readerContribution = sourceWorkspaceContribution(views, statuses, "reader");
  const ReadingActions = readerContribution?.sourceActions?.ObjectActions;
  return <AgentConversationAdaptersProvider {...(WorkspaceSession ? {WorkspaceSession} : {})}><ReadingNotePresentationProvider {...(ReadingActions ? {ResearchActions: ReadingActions} : {})}><WorkspaceTabsProvider><AppContent composition={composition} runtimeAgentRole={runtimeAgentRole} {...props}/><div hidden aria-hidden="true">{runtimeAgentRole.host}</div></WorkspaceTabsProvider></ReadingNotePresentationProvider></AgentConversationAdaptersProvider>;
}
