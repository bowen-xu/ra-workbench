import { ArrowLeft } from "lucide-react";
import { notify } from "../../../services/notifications";
import { ControlHint } from "../../../public/overlay";
import type { AgentCanvasMessage } from "../AgentCanvasMessage";
import { useAgentContextCandidates } from "./AgentContextProvider";
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { AgentConversationSummary } from "@research-assistant/core/agent";
import { agentContextGateway, type AgentContextGateway } from "../../../services/agentContextGateway";
import { agentArchiveGateway, agentCatalogGateway, agentMetadataGateway, agentSearchGateway, agentDeletionGateway, agentConversationExportGateway } from "../../../services/agentGateway";
import { getAppStorage } from "../../../runtime/appStorage";
import { AgentPanel, type AgentPanelProps } from "../presentation/AgentPanel";
import { BoundConversationList } from "../BoundConversationList";
import { IndependentAgentSessionController } from "./IndependentAgentSession";
import { contextDirectoryGateway, type AgentContextDirectory } from "./contextDirectoryGateway";
import { agentEventBus } from "../bus/agentEventBus";
import {
  NavigationEpochController,
  independentSessionStorage,
} from "../session/agentNavigationCoordinator";
import { useWorkspaceConversationSession } from "./AgentConversationAdapters";
/** One catalog and identity for every conversation; execution context selects adapters. */

interface PublishedSessionPanelProps {
  readonly id: string;
  readonly props: AgentPanelProps;
}

class SessionPanelPropsStore {
  private current: PublishedSessionPanelProps | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): PublishedSessionPanelProps | null => this.current;

  readonly publish = (id: string, props: AgentPanelProps): void => {
    this.current = { id, props };
    for (const listener of this.listeners) {
      listener();
    }
  };
}

function PersistentIndependentAgentPanel({
  store,
  activeSessionId,
  fallbackProps,
}: {
  readonly store: SessionPanelPropsStore;
  readonly activeSessionId: string | null;
  readonly fallbackProps: AgentPanelProps;
}): React.JSX.Element {
  const published = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const effectiveProps = activeSessionId !== null && published?.id === activeSessionId
    ? published.props
    : fallbackProps;
  return <AgentPanel {...effectiveProps} />;
}

export function IndependentAgentWorkspace({ messageRequest, draftRequest = 0, open, onOpenChange, headerControls, drawer, gateway = agentContextGateway, workspaceActive = false, navigationPending = false, navigationRevision = 0, externalId, onSelectionStarted, onSelectContext, onArchiveContext, onDeleteContext }: {
  readonly messageRequest?: AgentCanvasMessage | null;
  readonly draftRequest?: number;
  readonly open: boolean;
  readonly onOpenChange: (value: boolean) => void;
  readonly headerControls: ReactNode;
  readonly drawer: (content: ReactNode) => ReactNode;
  readonly gateway?: AgentContextGateway;
  readonly workspaceActive?: boolean;
  readonly navigationPending?: boolean;
  readonly externalId?: string | null;
  readonly navigationRevision?: number;
  readonly onSelectionStarted?: () => void;
  readonly onSelectContext?: (id: string, directory: AgentContextDirectory | null, archived: boolean) => void;
  readonly onArchiveContext?: (id: string, archived: boolean) => void;
  readonly onDeleteContext?: (id: string) => void;
}): React.JSX.Element {
  const WorkspaceConversationSession = useWorkspaceConversationSession();
  const candidates = useAgentContextCandidates();
  const storage = getAppStorage();
  const [handledDraftRequest, setHandledDraftRequest] = useState(0);
  const [id, setId] = useState<string | null>(null);
  const [selected, setSelected] = useState<AgentConversationSummary | null>(null);
  const [subagentOrigin, setSubagentOrigin] = useState<{
    readonly childId: string;
    readonly parentId: string;
    readonly parentTitle: string;
  } | null>(null);
  // Resolve the execution adapter without opening a resource page.
  const [selectedDirectory, setSelectedDirectory] = useState<{
    id: string;
    directory: AgentContextDirectory | null;
  } | null>(null);
  useEffect(() => {
    if (messageRequest && selectedDirectory?.id === id && selectedDirectory.directory && !WorkspaceConversationSession) {
      messageRequest.reject(Object.assign(new Error("当前工作台尚未接入写作对话。"), { code: "agent_execution_adapter_unavailable" }));
    }
  }, [messageRequest, selectedDirectory, id, WorkspaceConversationSession]);
  const [pending, setPending] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [restoreId, setRestoreId] = useState<string | null>(null);
  const persistence = useRef<{
    id: string;
    promise: Promise<void>;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<string | undefined>(undefined);
  const alive = useRef(true);
  const generation = useRef(new NavigationEpochController());
  const creating = useRef(false);
  const selectionInFlight = useRef(false);
  const verifiedSelectionRef = useRef<{ readonly id: string; readonly revealed: boolean } | null>(null);
  const routedMessageRequest = useRef<AgentCanvasMessage | null>(null);
  const messageRequestRef = useRef<AgentCanvasMessage | null | undefined>(messageRequest);
  messageRequestRef.current = messageRequest;
  const errorOwner = useRef<AgentCanvasMessage | null>(null);
  const previousNavigationRevision = useRef(navigationRevision);
  useLayoutEffect(() => {
    if (previousNavigationRevision.current === navigationRevision)
      return;
    previousNavigationRevision.current = navigationRevision;
    // A newer canvas navigation owns the UI even if old metadata reads return
    // later. This invalidates presentation only; it does not stop Agent work.
    generation.current.advance();
    selectionInFlight.current = false;
    setBusy(false);
  }, [navigationRevision]);
  const navigation = useRef({ onSelectContext, onOpenChange });
  navigation.current = { onSelectContext, onOpenChange };
  const retrySelection = useRef<{
    id: string;
    archived: boolean;
    reveal: boolean;
  } | null>(null);
  useEffect(() => {
    if (!error || busy)
      return;
    const failedGeneration = generation.current.current;
    const retry = retrySelection.current;
    notify.error(error, {
      action: {
        label: "重新核对",
        onClick: () => {
          if (!alive.current || !generation.current.isCurrent(failedGeneration))
            return;
          if (retry) {
            void select(retry.id, retry.archived, retry.reveal);
          } else if (restoreId) {
            void select(restoreId, false, false);
          } else {
            void create();
          }
        },
      },
    });
  }, [error, busy, restoreId]);
  useEffect(() => {
    return agentEventBus.onConversationTitleChanged(() => {
      setRefresh(value => value + 1);
    });
  }, []);
  const requestedConversationId = messageRequest?.options?.conversationId?.trim() || null;
  async function select(
    next: string,
    archived = false,
    reveal = true,
    options?: { readonly refreshList?: boolean; readonly failOnNotFound?: boolean },
  ): Promise<void> {
    if (creating.current || sessionBusy)
      return;
    // Both reads may finish after another click or host change. Only the latest
    // generation may publish the selection, error, or busy state.
    const request = generation.current.advance();
    selectionInFlight.current = true;
    retrySelection.current = null;
    setBusy(true);
    errorOwner.current = null;
    setError(undefined);
    let metadataConfirmed = false;
    try {
      const [metadataResult, directoryResult] = await Promise.allSettled([
        agentMetadataGateway.read({ id: next }),
        contextDirectoryGateway.read(next),
      ]);
      if (metadataResult.status === "rejected") {
        throw metadataResult.reason;
      }
      metadataConfirmed = true;
      const metadata = metadataResult.value;
      if (!alive.current || !generation.current.isCurrent(request))
        return;
      if (directoryResult.status === "rejected") {
        throw directoryResult.reason;
      }
      const directory = directoryResult.value;
      independentSessionStorage.selectPersisted(storage, next);
      verifiedSelectionRef.current = { id: next, revealed: reveal };
      setId(next);
      setSelected(metadata);
      setSelectedDirectory({ id: next, directory });
      setPending(false);
      if (options?.refreshList) {
        setRefresh(value => value + 1);
      }
      if (reveal) {
        navigation.current.onSelectContext?.(next, directory, metadata.archived ?? archived);
        navigation.current.onOpenChange(true);
      }
    } catch (reason) {
      if (!alive.current || !generation.current.isCurrent(request))
        return;
      if (!reveal && !metadataConfirmed && reason === "notFound" && !options?.failOnNotFound) {
        independentSessionStorage.clearObsoleteSelectionIfMatching(storage, next);
        verifiedSelectionRef.current = null;
        setId(null);
        setSelected(null);
        setPending(false);
        setRestoreId(null);
      } else {
        retrySelection.current = {
          id: next,
          archived,
          reveal,
        };
        errorOwner.current = messageRequestRef.current ?? null;
        setError(!metadataConfirmed && reason === "notFound" ? "找不到目标对话，请重试。" : "无法核对对话及上下文，请重试。");
      }
    } finally {
      if (alive.current && generation.current.isCurrent(request)) {
        selectionInFlight.current = false;
        setBusy(false);
      }
    }
  }
  // Selection belongs to the storage identity, not the active workspace's
  // execution gateway. Gateway replacement must not cancel a user selection.
  useEffect(() => {
    alive.current = true;
    const startup = independentSessionStorage.readStartupSelection(storage);
    if (startup.kind === "pending") {
      setId(startup.conversationId);
      setPending(true);
      setRestoring(false);
    } else if (startup.kind === "persisted") {
      setRestoreId(startup.conversationId);
      void select(startup.conversationId, false, false).finally(() => {
        if (alive.current)
          setRestoring(false);
      });
    } else {
      setRestoring(false);
    }
    return () => {
      alive.current = false;
      generation.current.advance();
    };
  }, [storage]);
  useEffect(() => {
    if (navigationPending) {
      generation.current.advance();
      selectionInFlight.current = false;
      verifiedSelectionRef.current = null;
      setBusy(false);
    }
  }, [navigationPending]);
  // Do not reselect the previous id while an explicit selection is in flight or
  // when this id has already been verified and revealed for the current session.
  useEffect(() => {
    if (open && id && !pending && !selectionInFlight.current && !workspaceActive && !navigationPending && !messageRequest) {
      const alreadyVerified = verifiedSelectionRef.current?.id === id
        && verifiedSelectionRef.current.revealed
        && selectedDirectory?.id === id
        && selected?.id === id;
      if (!alreadyVerified) {
        void select(id);
      }
    }
  }, [open, id, pending, workspaceActive, navigationPending, messageRequest]);
  useEffect(() => {
    if (!workspaceActive && !navigationPending && (open || messageRequest) && !id && !busy && !restoring && !error && !requestedConversationId) {
      void create(messageRequest?.options?.reveal !== false);
    }
  }, [open, messageRequest, id, busy, restoring, error, workspaceActive, navigationPending, requestedConversationId]);
  useEffect(() => {
    if (!requestedConversationId || !messageRequest || workspaceActive || navigationPending)
      return;
    if (!pending && id === requestedConversationId && selectedDirectory?.id === requestedConversationId)
      return;
    if (routedMessageRequest.current === messageRequest)
      return;
    if (creating.current || sessionBusy) {
      routedMessageRequest.current = messageRequest;
      messageRequest.reject(new Error("聊天窗正在处理请求，请稍后重试。"));
      return;
    }
    routedMessageRequest.current = messageRequest;
    void select(requestedConversationId, false, messageRequest.options?.reveal !== false, {
      refreshList: true,
      failOnNotFound: true,
    });
  }, [requestedConversationId, id, pending, selectedDirectory, workspaceActive, navigationPending, sessionBusy, messageRequest]);
  useEffect(() => {
    if (draftRequest <= 0)
      return;
    if (sessionBusy) {
      messageRequest?.reject(new Error("聊天窗正在处理请求，请稍后重试。"));
      setHandledDraftRequest(draftRequest);
      return;
    }
    void create(messageRequest?.options?.reveal !== false).then(() => {
      if (alive.current)
        setHandledDraftRequest(draftRequest);
    });
  }, [draftRequest]);
  useEffect(() => {
    if (externalId && externalId !== id && externalId !== requestedConversationId) {
      const request = generation.current.advance();
      selectionInFlight.current = false;
      verifiedSelectionRef.current = null;
      setBusy(false);
      setRestoreId(null);
      errorOwner.current = null;
      setError(undefined);
      setId(externalId);
      setPending(false);
      setSelected(null);
      setSelectedDirectory(null);
      independentSessionStorage.selectPersisted(storage, externalId);
      void agentMetadataGateway.read({ id: externalId }).then(row => {
        if (alive.current && generation.current.isCurrent(request))
          setSelected(row);
      }).catch(() => undefined);
    }
  }, [externalId, requestedConversationId]);
  async function refreshSelected(): Promise<void> {
    if (!id)
      return;
    const current = id;
    try {
      const row = await agentMetadataGateway.read({ id: current });
      if (alive.current && current === independentSessionStorage.readSelectedId(storage))
        setSelected(row);
    } catch {
      /* Deleted metadata is cleared by the mutation callback. */
    }
  }
  async function create(reveal = true): Promise<void> {
    if (creating.current || sessionBusy)
      return;
    creating.current = true;
    selectionInFlight.current = false;
    verifiedSelectionRef.current = null;
    retrySelection.current = null;
    setCreatingBusy(true);
    setBusy(true);
    errorOwner.current = null;
    setError(undefined);
    try {
      const next = independentSessionStorage.preparePendingDraft(storage, candidates);
      generation.current.advance();
      setId(next);
      setSelected(null);
      setSelectedDirectory(null);
      setPending(true);
      if (reveal) {
        onSelectContext?.(next, null, false);
        onOpenChange(true);
      }
    } catch (reason) {
      if (alive.current) {
        errorOwner.current = messageRequestRef.current ?? null;
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      creating.current = false;
      if (alive.current) {
        setCreatingBusy(false);
        setBusy(false);
      }
    }
  }
  async function ensureCreated(): Promise<void> {
    if (!id || !pending || !independentSessionStorage.isPendingId(storage, id))
      return;
    if (persistence.current?.id === id)
      return persistence.current.promise;
    const current = id;
    const promise = (async () => {
      await gateway.sessions.create(current);
      const row = await agentMetadataGateway.read({ id: current });
      const stillSelected = independentSessionStorage.confirmPersisted(storage, current);
      if (alive.current && stillSelected) {
        setPending(false);
        setSelected(row);
        setSelectedDirectory({ id: current, directory: null });
        setRefresh(v => v + 1);
      }
    })();
    persistence.current = { id: current, promise };
    try {
      await promise;
    } finally {
      if (persistence.current?.promise === promise)
        persistence.current = null;
    }
  }
  function archiveChanged(next: string, archived: boolean): void {
    if (next === id)
      setSelected(row => row ? { ...row, archived } : row);
    onArchiveContext?.(next, archived);
  }
  function deleted(next: string): void {
    independentSessionStorage.purgeDeletedConversation(storage, next);
    if (next === id) {
      generation.current.advance();
      setId(null);
      setSelected(null);
      onSelectContext?.(next, null, false);
    }
    onDeleteContext?.(next);
  }
  useEffect(() => {
    if (
      messageRequest &&
      error &&
      !busy &&
      !selectionInFlight.current &&
      !creating.current &&
      (errorOwner.current === messageRequest || (!id && !requestedConversationId))
    )
      messageRequest.reject(new Error(error));
  }, [messageRequest, error, busy, id, requestedConversationId]);
  // Metadata/directory reads set busy but must not lock the list: another click
  // can supersede them. Creation and session-owned operations retain their guard.
  const list = <div inert={creatingBusy || sessionBusy}><BoundConversationList binding={null} selectedId={id} pendingConversationId={pending ? id : null} onCreate={() => void create()} onSelect={(next, archived) => {
    onSelectionStarted?.();
    void select(next, archived);
  }} onArchiveChange={archiveChanged} onDeleted={deleted} onRefreshSelected={() => void refreshSelected()} refreshToken={refresh} catalog={agentCatalogGateway} metadata={agentMetadataGateway} archives={agentArchiveGateway} search={agentSearchGateway} deletions={agentDeletionGateway} exports={agentConversationExportGateway}/></div>;
  const panelPropsStoreRef = useRef<SessionPanelPropsStore | null>(null);
  if (panelPropsStoreRef.current === null) {
    panelPropsStoreRef.current = new SessionPanelPropsStore();
  }
  const panelPropsStore = panelPropsStoreRef.current;
  const publishPanelProps = useCallback((sessionId: string, panelProps: AgentPanelProps) => {
    panelPropsStore.publish(sessionId, panelProps);
  }, [panelPropsStore]);
  const independentReady = id !== null && (pending || selectedDirectory?.id === id);
  const deliverableMessageRequest =
    messageRequest &&
    handledDraftRequest === draftRequest &&
    (!requestedConversationId || (!pending && id === requestedConversationId && selectedDirectory?.id === requestedConversationId))
      ? messageRequest
      : null;
  const isDirectoryBound = Boolean(id && independentReady && selectedDirectory?.id === id && selectedDirectory.directory);
  const useWorkspaceBoundSession = isDirectoryBound && Boolean(WorkspaceConversationSession);
  const useIndependentController = Boolean(id && independentReady && !isDirectoryBound);
  const fallbackPanelProps: AgentPanelProps = isDirectoryBound && !WorkspaceConversationSession
    ? {
      independentContext: true,
      showLauncher: false,
      open,
      onOpenChange,
      headerControls,
      conversationTitle: selected?.title ?? "对话",
      historyReady: true,
      inputDisabled: true,
      disabledReason: "当前工作台尚未接入写作对话",
    }
    : {
      independentContext: true,
      showLauncher: false,
      open,
      onOpenChange,
      headerControls,
      historyReady: !!error,
      inputDisabled: true,
      isSubmitting: busy || restoring,
      submittingText: "正在核对对话状态……",
      disabledReason: "正在核对对话……",
    };
  return <>{!workspaceActive && (useWorkspaceBoundSession && id && selectedDirectory?.directory && WorkspaceConversationSession
      ? <Suspense fallback={<AgentPanel independentContext showLauncher={false} open={open} onOpenChange={onOpenChange} headerControls={headerControls} historyReady={false} inputDisabled isSubmitting submittingText="正在读取对话……"/>}><WorkspaceConversationSession messageRequest={deliverableMessageRequest} key={id} id={id} directory={selectedDirectory.directory} title={selected?.title ?? "对话"} archived={selected?.archived ?? false} open={open} onOpenChange={onOpenChange} headerControls={headerControls} onRenamed={row => {
        setSelected(row);
        setRefresh(value => value + 1);
      }}/></Suspense>
      : <>
        {useIndependentController && id && <IndependentAgentSessionController messageRequest={deliverableMessageRequest} key={id} pending={pending} ensureCreated={ensureCreated} id={id} onPanelProps={publishPanelProps} onOpenChildTask={childId => {
          setSubagentOrigin(prev => ({
            childId,
            parentId: prev?.childId === id ? prev.parentId : id,
            parentTitle: prev?.childId === id ? prev.parentTitle : (selected?.title ?? "主对话"),
          }));
          void select(childId, false, true);
        }} onRenamed={row => {
          if (alive.current && independentSessionStorage.readSelectedId(storage) === row.id)
            setSelected(row);
          if (alive.current)
            setRefresh(value => value + 1);
        }} onRefreshTitle={() => void refreshSelected()} title={selected?.title ?? "新对话"} archived={selected?.archived ?? false} gateway={gateway} open={open} onOpenChange={onOpenChange} headerControls={subagentOrigin?.childId === id ? <>{headerControls}<div className="agent-header-actions"><ControlHint content={`返回主对话：${subagentOrigin.parentTitle}`}><button type="button" aria-label={`返回主对话：${subagentOrigin.parentTitle}`} onClick={() => {
          const targetParent = subagentOrigin.parentId;
          setSubagentOrigin(null);
          void select(targetParent, false, true);
        }}><ArrowLeft size={16} aria-hidden="true" /></button></ControlHint></div></> : headerControls} onBusyChange={setSessionBusy} onDirectoryChanged={directory => {
          setSelectedDirectory({ id, directory });
          onSelectContext?.(id, directory, false);
        }} onStarted={() => {
          setRefresh(v => v + 1);
          void refreshSelected();
        }}/>}
        <PersistentIndependentAgentPanel store={panelPropsStore} activeSessionId={useIndependentController ? id : null} fallbackProps={fallbackPanelProps} />
      </>)}{drawer(list)}</>;
}
