import type { AgentPanelProps } from "./agentPanelTypes";

export type { AgentSubmitOptions } from "./agentPanelTypes";
import { useAgentTranscriptScroll } from "./useAgentTranscriptScroll";
import { Dialog } from "../../../public/overlay";
import { AgentApprovalQueue } from "./AgentApprovalQueue";
import { ConversationHeaderTitle } from "../../../public/agentConversations/ConversationHeaderTitle";
import { ControlHint } from "../../../public/overlay";
import { AgentReferenceCountBadge, useAgentDraftReferenceCount } from "../../../public/agentSubmission/AgentDraftReferenceCount";
import { AgentActivityIcon, agentLauncherDescription, usePublishAgentActivity } from "../../../public/agentPresentation/AgentActivity";
import { AgentComposerInputState } from "../../../public/agentSubmission/AgentComposerInputState";
import { AgentComposerTextInput, type AgentComposerInputHandle, type AgentComposerKeyEvent } from "../../../public/agentSubmission/AgentComposerTextInput";
import { AgentMessageSelectionAction } from "../../../public/agentPresentation/AgentMessageSelectionAction";
import { AlertCircle, ArrowUp, Ban, CircleCheck, GripVertical, LoaderCircle, MessageCircle, Minus, Network, Pin, Square, SquareMenu, Target, X } from "lucide-react";
import { ScrollArea, Shimmer, Skeleton, UiPopover } from "../../../public/ui";
import { useScrollEdges } from "../../../public/layout";
import { SubagentOpenContext, type SubagentContextValue, type SubagentStatus } from "./SubagentOpenContext";
import { useAgentChatPin } from "../../../public/agentPresentation/AgentChatPin";
import { ReturnToBottomButton } from "./ReturnToBottomButton";
import { useReturnToBottomVisibility } from "./useReturnToBottomVisibility";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";
import { AgentCanvasNavigationFailure } from "../../../public/agentPresentation/AgentCanvasNavigationError";
import type { LlmModelSelection } from "@research-assistant/core/ai";
import { SpeechInputButton } from "../../../public/speech";
import type { SpeechInputState } from "../../../public/speech";
import { AgentContextControl, type AgentContextScope } from "./AgentContextControl";
import { AgentTranscript } from "./AgentTranscript";

export type { AgentMessageView } from "./AgentMessageView";
import { useAgentComposerInput } from "../../../public/agentSubmission/useAgentComposerInput";
import type { AgentCommandIntent } from "../../../public/agentSubmission/useAgentCommandPicker";
import { parseGoalCommandArguments } from "../../../public/agentSubmission/agentComposerCommands";
import { compactRunningMessage } from "../../../public/agentSubmission/dispatchQueuedAgentCommand";
import { notify } from "../../../public/feedback";
import type { AgentInputDraft, AgentUserInput } from "@research-assistant/core/agent";
import { useAgentWebAccessPolicy } from "./useAgentWebAccessPolicy";
import { useAgentPanelFocusController } from "./useAgentPanelFocusController";
import { getOptionalCapability } from "../../../public/domainCapabilities";
import { getCapabilityServiceRevision, subscribeCapabilityServices } from "../../../runtime/plugins/capabilityServices";
import { AgentComposerAddMenu } from "./AgentComposerAddMenu";
import { AgentModelControl } from "./AgentModelControl";
import "../AgentLauncher.css";
import "./AgentPanel.css";
import { useAgentDock } from "./useAgentDock";
import { useAgentSize } from "./useAgentSize";
import { useMessageSearchTarget } from "../../../public/agentPresentation/useMessageSearchTarget";
import { useShortcutBindings } from "../../../public/settings";
import { formatShortcut } from "../../../public/settings";

const noDraftSubscription = (): (() => void) => () => undefined;
const emptyComposerDraft: AgentInputDraft = { text: "", bindings: [] };
const CHAT_OVERLAYS = ".agent-trigger, [data-agent-conversation-trigger], .agent-canvas-conversations:not([hidden]), .agent-reference-picker, .agent-command-picker, .agent-composer-add-menu, .agent-model-picker-popover, .agent-context-dialog, .agent-message-selection-action, .agent-evidence-popover, .annotation-comment-popover, .agent-subagents-popover";

function formatGoalHistoryDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe < 60) return `${safe}秒`;
  const minutes = Math.floor(safe / 60);
  const remSeconds = safe % 60;
  if (minutes < 60) return remSeconds > 0 ? `${minutes}分${remSeconds}秒` : `${minutes}分钟`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}小时${remMinutes}分` : `${hours}小时`;
}

function formatGoalHistoryTokens(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(1)}M tokens`;
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(1)}k tokens`;
  return `${safe} tokens`;
}

function formatGoalHistoryCompletedAt(completedAtMs: number): string {
  if (!Number.isFinite(completedAtMs) || completedAtMs <= 0) return "";
  const date = new Date(completedAtMs);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return sameDay ? time : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
}

export type { AgentPanelProps };

function SubagentPopoverStatusIcon({ status }: { readonly status: SubagentStatus }): React.JSX.Element {
  switch (status) {
    case "running":
      return (
        <span className="agent-subagents-popover-status running" aria-hidden="true">
          <LoaderCircle size={14} className="spinning" />
        </span>
      );
    case "completed":
      return (
        <span className="agent-subagents-popover-status completed" aria-hidden="true">
          <CircleCheck size={14} />
        </span>
      );
    case "canceled":
      return (
        <span className="agent-subagents-popover-status canceled" aria-hidden="true">
          <Ban size={14} />
        </span>
      );
    case "failed":
    case "recovery_required":
      return (
        <span className="agent-subagents-popover-status error" aria-hidden="true">
          <AlertCircle size={14} />
        </span>
      );
  }
}

function AgentComposerActiveOptions({ goalMode, includeSourceRetrieval, onClearGoal, onClearSourceRetrieval }: {
  readonly goalMode: boolean;
  readonly includeSourceRetrieval: boolean;
  readonly onClearGoal: () => void;
  readonly onClearSourceRetrieval: () => void;
}): React.JSX.Element | null {
  if (!goalMode && !includeSourceRetrieval)
    return null;
  return <div aria-label="已启用的 Agent 选项" className="agent-composer-active-options">
  {goalMode && <ControlHint content="清除目标"><button aria-label="清除目标" className="agent-composer-active-option" onClick={onClearGoal} type="button"><Target aria-hidden="true" size={17}/><X aria-hidden="true" className="agent-composer-active-option-clear" size={15}/></button></ControlHint>}
  {includeSourceRetrieval && <ControlHint content="清除参考来源检索"><button aria-label="关闭参考来源检索" className="agent-composer-active-option" onClick={onClearSourceRetrieval} type="button"><Network aria-hidden="true" size={17}/><X aria-hidden="true" className="agent-composer-active-option-clear" size={15}/></button></ControlHint>}
  </div>;
}

export function AgentPanel({ onSubmitCommand, activeTaskKind, approvalConversationId, pluginToolApprovalGateway, conversationBootstrap, conversationPending = false, conversationLastModel, goalMode: controlledGoalMode, onGoalModeChange, goalModeAllowed, onGoalAction, independentContext = false, headerControls, showLauncher = true, dismissOnOutsideClick = true, inputDisabled = false, suppressPreparing = false, isSubmitting: sending = false, queuePreparation, hasPendingSubmission = false, submittingText = "正在核对请求……", turnAttachment, turnFeedback, turnAttachmentPaths, messageExtras, readMessageData, messageActions, historyActions, historyHeader, searchTarget, historyReady = true, historyError = false, hasEarlierTurns = false, loadingEarlier = false, onLoadEarlier, activePath, contextUsage, modelGateway, sourceRetrievalAvailable: controlledSourceRetrievalAvailable, resourceGateways, commandGateway, commandExecution, onQueueCommand, draftResources, resourceScope, disabledReason, isRunning = false, thinkingStartedAtMs, conversationTitle, conversationRename, messages = [], childTasks = [], completedGoals = [], onOpenChildTask, onCancel, onCancelSending, cancelSendingPending = false, onSteer, steeringPending = false, onOpenChange, onSubmit, onModelSelectionChange, open: controlledOpen, defaultSize, draft: controlledDraft, onDraftChange, submissionControls, composerAccessory, contextControls, onQueue, queueDraftEditing = false, queueDisabled = false, }: AgentPanelProps): React.JSX.Element {
  const isSubmitting = sending || !!queuePreparation || cancelSendingPending;
  const panelId = useId();
  const shortcuts = useShortcutBindings();
  const [pinned, setPinned] = useAgentChatPin();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const [hasOpened, setHasOpened] = useState(open);
  useLayoutEffect(() => {
    if (open)
      setHasOpened(true);
  }, [open]);
  const docking = useAgentDock(open);
  const { heightPreset, widthPreset, widthResizing, currentWidth, currentHeight, maximumWidth, maximumHeight, minimumWidth, minimumHeight, adjustWidth, adjustHeight, onResizePointerDown, onResizePointerMove, onResizePointerUp, edgeResizeProps } = useAgentSize(defaultSize, docking.dock !== "right");
  const resizeSides = docking.dock === "right" ? ["left"] as const : ["left", "right"] as const;
  const [internalDraft, setInternalDraft] = useState("");
  const storedDraft = useSyncExternalStore(draftResources?.subscribe ?? noDraftSubscription, () => draftResources?.subscribe ? draftResources.draft() : emptyComposerDraft);
  const draft = controlledDraft ?? (draftResources?.subscribe ? storedDraft.text : internalDraft);
  function setDraft(value: string): void {
    if (controlledDraft === undefined)
      setInternalDraft(value);
    onDraftChange?.(value);
  }
  const [contextScope, setContextScope] = useState<AgentContextScope>(activePath === undefined ? "workspace" : "current-file");
  const [internalGoalMode, setInternalGoalMode] = useState(false);
  const effectiveGoalModeAllowed = goalModeAllowed ?? (independentContext || resourceScope === undefined);
  const goalMode = controlledGoalMode ?? internalGoalMode;
  const effectiveGoalMode = effectiveGoalModeAllowed && goalMode;
  function setGoalMode(next: boolean): void {
    if (next && !effectiveGoalModeAllowed) {
      notify.info("当前上下文已关闭目标模式");
      return;
    }
    if (controlledGoalMode === undefined)
      setInternalGoalMode(next);
    onGoalModeChange?.(next);
  }
  const [modelSelection, setModelSelection] = useState<LlmModelSelection | undefined>(undefined);
  useEffect(() => {
    onModelSelectionChange?.(modelSelection);
  }, [modelSelection, onModelSelectionChange]);
  useSyncExternalStore(subscribeCapabilityServices, getCapabilityServiceRevision);
  const sourceRetrievalAvailable = controlledSourceRetrievalAvailable ?? Boolean(getOptionalCapability("source.retrieval", 1));
  const [includeSourceRetrieval, setIncludeSourceRetrieval] = useState(false);
  const effectiveSourceRetrieval = sourceRetrievalAvailable && includeSourceRetrieval;
  const activeConversationId = approvalConversationId ?? resourceScope?.conversationId ?? null;
  const persistedConversationId = activeConversationId && !conversationPending ? activeConversationId : null;
  const webAccess = useAgentWebAccessPolicy({
    activeConversationId,
    persistedConversationId,
    open,
    ...(conversationBootstrap?.webAccessPolicy !== undefined ? { initialPolicy: conversationBootstrap.webAccessPolicy } : {}),
    ...(conversationBootstrap ? { skipInitialFetch: conversationBootstrap.skipInitialFetch } : {}),
  });
  const [speechInputState, setSpeechInputState] = useState<SpeechInputState>("idle");
  const contextScopeWasChosenRef = useRef(false);
  const composerRef = useRef<AgentComposerInputHandle>(null);
  const sendScope = JSON.stringify([
    approvalConversationId ?? resourceScope?.conversationId ?? null,
    resourceScope?.kind ?? null,
    resourceScope?.resourceId ?? null,
  ]);
  const inputResources = useAgentComposerInput({
    text: draft,
    setText: setDraft,
    input: composerRef,
    conversationId: activeConversationId,
    commandAfterMessageId: messages.at(-1)?.id,
    onCommand: submitCommand,
    onGoalCommand: handleGoalCommand,
    goalModeAllowed: effectiveGoalModeAllowed,
    ...(commandExecution ? { commandExecution } : {}),
    ...(draftResources ? { access: draftResources } : {}),
    ...(resourceScope ? { scope: resourceScope } : {}),
    ...(resourceGateways ? { gateways: resourceGateways } : {}),
    ...(commandGateway ? { commandGateway } : {}),
  });
  const referenceCount = useAgentDraftReferenceCount(inputResources.draft);
  const visibleContextUsage = inputResources.contextUsage ?? contextUsage;
  function dispatchInput(callback: ((text: string, input?: readonly AgentUserInput[]) => void) | undefined, text: string) {
    const submitted = inputResources.submission();
    if (submitted.userInput.length) {
      callback?.(submitted.text, submitted.userInput);
    } else {
      callback?.(text);
    }
  }
  const { messagesRef, transcriptContentRef, awayFromBottom, returnToBottom } = useAgentTranscriptScroll({
    open,
    historyReady,
    historyError,
    searchTarget,
    messages,
    childTasks,
    conversationScopeKey: activeConversationId,
  });
  const returnButton = useReturnToBottomVisibility(messagesRef, transcriptContentRef, open, activeConversationId);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const composerDisabled = !isRunning && (!historyReady || historyError);
  const focusController = useAgentPanelFocusController({
    open,
    sendScope,
    isSubmitting,
    composerDisabled,
    inputDisabled,
    composerRef,
    triggerRef,
  });
  const preparingText = cancelSendingPending ? "正在停止发送……" : queuePreparation ? queuePreparation.status === "sending" ? "发送中…" : "消息发送状态待确认"
    : isSubmitting ? submittingText : composerDisabled && !suppressPreparing && draft.length === 0 ? "准备中……" : null;
  const hasDraft = draft.trim().length > 0;
  const taskActive = isRunning || inputResources.commandPending;
  const launcherActive = isSubmitting || taskActive;
  usePublishAgentActivity(launcherActive);
  const canSubmit = hasDraft
    && !composerDisabled
    && !isSubmitting
    && disabledReason === undefined
    && onSubmit !== undefined
    && !taskActive
    && speechInputState === "idle";
  const canQueue = !!onQueue && !queueDisabled && !steeringPending && hasDraft
    && !composerDisabled && !isSubmitting
    && disabledReason === undefined && speechInputState === "idle";
  const canSteer = taskActive && !inputResources.commandPending && !!onSteer && !steeringPending && hasDraft
    && !isSubmitting && disabledReason === undefined && speechInputState === "idle";
  const canDirectSteer = !inputResources.commandPending && !!onSteer && !steeringPending && draft.trim().length > 0
    && !composerDisabled && !isSubmitting && disabledReason === undefined && speechInputState === "idle";
  const searchNavigation = useMessageSearchTarget(searchTarget, open, messagesRef, messages, historyReady, historyError, {
    hasEarlierTurns,
    loadingEarlier,
    onLoadEarlier,
  });
  function setOpen(next: boolean): void {
    if (controlledOpen === undefined)
      setInternalOpen(next);
    onOpenChange?.(next);
  }
  useEffect(() => {
    if (activePath === undefined) {
      setContextScope("workspace");
      return;
    }
    if (!contextScopeWasChosenRef.current)
      setContextScope("current-file");
  }, [activePath]);
  function hide(): void {
    focusController.requestTriggerFocusOnClose();
    setOpen(false);
  }
  function submit(event?: FormEvent): void {
    event?.preventDefault();
    if (isSubmitting)
      return;
    if (inputResources.consumeCommand())
      return;
    const value = draft.trim();
    if (queueDraftEditing) {
      if (canQueue)
        dispatchInput(onQueue, value);
      return;
    }
    if (taskActive) {
      // When a queue exists, a temporary queue lock must not turn Enter into
      // a different delivery action. Direct steering remains explicit.
      if (canQueue) {
        dispatchInput(onQueue, value);
      } else if (!onQueue && canSteer)
        dispatchInput(onSteer, value);
      return;
    }
    if (!canSubmit)
      return;
    focusController.captureSendFocus();
    const submitted = inputResources.submission();
    const accepted = onSubmit?.(submitted.text, {
      ...(submitted.userInput.length ? { userInput: submitted.userInput } : {}),
      contextScope,
      ...(effectiveGoalMode ? { goalMode: true } : {}),
      ...(effectiveSourceRetrieval ? { includeSourceRetrieval: true } : {}),
      ...(modelSelection === undefined ? {} : { modelSelection }),
      ...(!persistedConversationId && webAccess.pendingOverride !== null ? { webAccessMode: webAccess.pendingOverride } : {}),
    });
    if (accepted === false)
      focusController.cancelSendFocus();
    // Managed drafts are consumed by their owner after the original receipt.
    // Merely dispatching a send must not erase pending or rejected input.
    if (controlledDraft === undefined && !draftResources && accepted !== false) {
      setDraft("");
    }
  }
  function handleGoalCommand(rawArguments: string): void {
    if (!effectiveGoalModeAllowed) {
      notify.info("当前上下文已关闭目标模式");
      return;
    }
    if (composerDisabled || isSubmitting || disabledReason !== undefined) {
      return;
    }
    const action = parseGoalCommandArguments(rawArguments);
    if (action.type === "pause") {
      if (controlledGoalMode === undefined) setInternalGoalMode(false);
      else if (!onGoalAction) onGoalModeChange?.(false);
      inputResources.change("");
      composerRef.current?.focus();
      void onGoalAction?.("pause");
      return;
    }
    if (action.type === "clear") {
      if (controlledGoalMode === undefined) setInternalGoalMode(false);
      else if (!onGoalAction) onGoalModeChange?.(false);
      inputResources.change("");
      composerRef.current?.focus();
      void onGoalAction?.("clear");
      return;
    }
    if (action.type === "resume") {
      if (controlledGoalMode === undefined) setInternalGoalMode(true);
      else if (!onGoalAction) onGoalModeChange?.(true);
      inputResources.change("");
      composerRef.current?.focus();
      void onGoalAction?.("resume");
      return;
    }
    if (action.type === "toggle") {
      setGoalMode(true);
      inputResources.change("");
      composerRef.current?.focus();
      return;
    }
    setGoalMode(true);
    const trimmed = action.objective;
    if (taskActive || queueDraftEditing || !onSubmit || speechInputState !== "idle") {
      inputResources.change(trimmed);
      composerRef.current?.focus();
      return;
    }
    focusController.captureSendFocus();
    const accepted = onSubmit(trimmed, {
      contextScope,
      goalMode: true,
      replaceGoal: true,
      ...(effectiveSourceRetrieval ? { includeSourceRetrieval: true } : {}),
      ...(modelSelection === undefined ? {} : { modelSelection }),
      ...(!persistedConversationId && webAccess.pendingOverride !== null ? { webAccessMode: webAccess.pendingOverride } : {}),
    });
    if (accepted === false) {
      focusController.cancelSendFocus();
      inputResources.change(trimmed);
      return;
    }
    if (controlledDraft === undefined && !draftResources) {
      inputResources.change("");
    } else {
      inputResources.change(trimmed);
    }
  }
  function submitCommand(text: string, intent: AgentCommandIntent): void {
    if (composerDisabled || isSubmitting || disabledReason || steeringPending || speechInputState !== "idle") {
      return;
    }
    if (taskActive && intent === "steer") {
      notify.error(compactRunningMessage);
      return;
    }
    if (taskActive || queueDraftEditing) {
      if (canQueue) {
        if (onQueueCommand) {
          onQueueCommand(text, draft);
        } else {
          onQueue?.(text);
        }
      }
      return;
    }
    if (onSubmitCommand) {
      onSubmitCommand(text, {
        contextScope,
        ...(modelSelection === undefined ? {} : { modelSelection }),
      });
    } else {
      void inputResources.executeCommand(draft);
    }
  }
  function onComposerKeyDown(event: AgentComposerKeyEvent): void {
    if (composerDisabled || inputDisabled || isSubmitting)
      return;
    if (event.nativeEvent.isComposing || inputResources.keyDown(event))
      return;
    if (event.key === "Enter" && !event.shiftKey && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (canDirectSteer)
        dispatchInput(onSteer, draft.trim());
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  }
  function onPanelKeyDown(event: KeyboardEvent<HTMLElement>): void {
    // Child controls handle explicit Tab actions before this bubbling guard.
    if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      return;
    }
    if (event.key !== "Escape" || !docking.dragging || event.nativeEvent.isComposing || event.defaultPrevented
      || document.querySelector('dialog[open], [aria-modal="true"]')) {
      return;
    }
    // Command menus own Escape; the host must not cancel a turn or hide itself
    // before Ariakit handles menu dismissal.
    if (event.target instanceof HTMLElement && event.target.closest('[role="menu"]')) {
      return;
    }
    // Escape only cancels the layout gesture; it never hides the chat panel.
    if (event.target instanceof HTMLSelectElement)
      return;
    event.preventDefault();
    event.stopPropagation();
    docking.cancelDrag();
  }
  const [runningSubagentsOpen, setRunningSubagentsOpen] = useState(false);
  const [allSubagentsOpen, setAllSubagentsOpen] = useState(false);
  const [expandedGoalHistoryId, setExpandedGoalHistoryId] = useState<string | null>(null);
  const overviewScrollRef = useRef<HTMLDivElement>(null);
  const runningScrollRef = useRef<HTMLDivElement>(null);
  const [popoverMaxHeight, setPopoverMaxHeight] = useState<number>(() => Math.max(120, Math.round(currentHeight * 0.8)));
  useLayoutEffect(() => {
    if (!allSubagentsOpen && !runningSubagentsOpen) return;
    const measure = () => {
      const rectHeight = docking.panelRef.current?.getBoundingClientRect().height ?? 0;
      const panelHeight = rectHeight > 0 ? rectHeight : currentHeight;
      setPopoverMaxHeight(Math.max(120, Math.round(panelHeight * 0.8)));
    };
    measure();
    const node = docking.panelRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [allSubagentsOpen, runningSubagentsOpen, currentHeight, docking.panelRef]);
  const subagentMetaById = useMemo(() => {
    const map = new Map<string, { title: string; focusSummary: string | null }>();
    const resultsByCallId = new Map<string, string>();
    for (const msg of messages) {
      if (msg.kind === "tool-result" && msg.toolCallId && !msg.toolError) {
        resultsByCallId.set(msg.toolCallId, msg.content);
      }
    }
    for (const msg of messages) {
      if (msg.kind === "tool-call" && msg.toolName === "research_spawn_agent") {
        let callTitle = "";
        try {
          const parsed = JSON.parse(msg.content) as { title?: unknown };
          if (typeof parsed.title === "string") callTitle = parsed.title.trim();
        } catch {
          // Ignore malformed tool-call payload.
        }
        const resRaw = msg.toolCallId ? resultsByCallId.get(msg.toolCallId) : undefined;
        if (resRaw) {
          try {
            const res = JSON.parse(resRaw) as { agentId?: unknown; title?: unknown; focusSummary?: unknown };
            if (typeof res.agentId === "string" && res.agentId.trim()) {
              map.set(res.agentId.trim().toLowerCase(), {
                title: typeof res.title === "string" && res.title.trim() ? res.title.trim() : callTitle,
                focusSummary: typeof res.focusSummary === "string" && res.focusSummary.trim() ? res.focusSummary.trim() : null,
              });
            }
          } catch {
            // Ignore malformed tool-result payload.
          }
        }
      } else if (msg.kind === "tool-result" && msg.toolName === "research_spawn_agent" && !msg.toolError) {
        try {
          const res = JSON.parse(msg.content) as { agentId?: unknown; title?: unknown; focusSummary?: unknown };
          if (typeof res.agentId === "string" && res.agentId.trim()) {
            const key = res.agentId.trim().toLowerCase();
            if (!map.has(key)) {
              map.set(key, {
                title: typeof res.title === "string" && res.title.trim() ? res.title.trim() : "",
                focusSummary: typeof res.focusSummary === "string" && res.focusSummary.trim() ? res.focusSummary.trim() : null,
              });
            }
          }
        } catch {
          // Ignore malformed tool-result payload.
        }
      }
    }
    return map;
  }, [messages]);
  const runningChildTasks = useMemo(
    () => childTasks.filter((task) => task.status === "running"),
    [childTasks],
  );
  const orderedChildTasks = useMemo(() => {
    if (childTasks.length <= 1) return childTasks;
    const running = childTasks.filter((task) => task.status === "running");
    const rest = childTasks.filter((task) => task.status !== "running");
    return [...running, ...rest];
  }, [childTasks]);
  const overviewScrollEdges = useScrollEdges(
    overviewScrollRef,
    `${orderedChildTasks.length}:${completedGoals.length}:${expandedGoalHistoryId ?? ""}:${popoverMaxHeight}`,
    allSubagentsOpen,
  );
  const runningScrollEdges = useScrollEdges(
    runningScrollRef,
    `${runningChildTasks.length}:${popoverMaxHeight}`,
    runningSubagentsOpen,
  );
  const subagentContextValue = useMemo<SubagentContextValue>(() => {
    const statusById = new Map<string, SubagentStatus>();
    for (const task of childTasks) {
      statusById.set(task.childConversationId.toLowerCase(), task.status);
    }
    return { onOpen: onOpenChildTask, statusById };
  }, [childTasks, onOpenChildTask]);
  const previousActiveConversationIdRef = useRef(activeConversationId);
  useEffect(() => {
    if (previousActiveConversationIdRef.current !== activeConversationId) {
      previousActiveConversationIdRef.current = activeConversationId;
      setIncludeSourceRetrieval(false);
      setRunningSubagentsOpen(false);
      setAllSubagentsOpen(false);
      setExpandedGoalHistoryId(null);
    }
  }, [activeConversationId]);
  useEffect(() => {
    if (!open || runningChildTasks.length === 0) setRunningSubagentsOpen(false);
  }, [open, runningChildTasks.length]);
  useEffect(() => {
    if (!open || (childTasks.length === 0 && completedGoals.length === 0)) {
      setAllSubagentsOpen(false);
      setExpandedGoalHistoryId(null);
    }
  }, [open, childTasks.length, completedGoals.length]);

  const launcher = !open && showLauncher ? <ControlHint content={launcherActive ? "正在处理消息，打开 AI 写作助手" : "打开 AI 写作助手"}><button aria-controls={panelId} aria-expanded="false" aria-label="打开 AI 写作助手" aria-busy={launcherActive} aria-description={agentLauncherDescription(launcherActive, referenceCount)} className="agent-trigger" onClick={() => setOpen(true)} ref={triggerRef} type="button"><AgentActivityIcon active={launcherActive}/><AgentReferenceCountBadge count={referenceCount}/></button></ControlHint> : null;
  // Hide the visited panel through Dialog instead of remounting the transcript.
  return <SubagentOpenContext.Provider value={subagentContextValue}>{launcher}{(hasOpened || open) && <Dialog open={open}
    // Layout transitions must not delay hiding this retained dialog.
    hidden={!open} unmountOnHide={false} modal={false} portal={false} backdrop={false} autoFocusOnShow={false} autoFocusOnHide={false} hideOnEscape={false} hideOnInteractOutside={(event) => !pinned && dismissOnOutsideClick && event.type === "click" && !docking.dragging && !widthResizing
        && !("nativeEvent" in event ? event.nativeEvent : event).composedPath().some(target => target instanceof Element && target.matches(CHAT_OVERLAYS))
        && !document.querySelector('dialog[open], [aria-modal="true"]')} getPersistentElements={() => document.querySelectorAll(CHAT_OVERLAYS)} onClose={() => setOpen(false)} render={<section ref={docking.panelRef}/>} aria-label={independentContext ? "研究助手" : "AI 写作助手"} aria-modal="false" className="agent-panel" id={panelId} onKeyDown={onPanelKeyDown} {...edgeResizeProps} role="dialog" data-height-preset={heightPreset} data-width-preset={widthPreset} data-width-resizing={widthResizing ? "true" : "false"} data-dock={docking.dock} data-dragging={docking.dragging ? "true" : "false"} style={{
      "--agent-height": `${currentHeight}px`,
      "--agent-width": `${currentWidth.value}px`,
      "--agent-drag-offset": `${docking.dragOffset}px`,
    } as CSSProperties}>
  <div aria-label={independentContext ? "调整研究助手高度" : "调整 AI 写作助手高度"} aria-orientation="horizontal" aria-valuemax={maximumHeight} aria-valuemin={minimumHeight} aria-valuenow={currentHeight} className="agent-resize" onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
          return;
        event.preventDefault();
        adjustHeight(event.key === "ArrowUp" ? 1 : -1);
      }} onPointerCancel={onResizePointerUp} onPointerDown={onResizePointerDown} onPointerMove={onResizePointerMove} onPointerUp={onResizePointerUp} role="separator" tabIndex={0}><span /></div>
  <header className="agent-header">
    <div className="agent-header-actions">
    <ControlHint content="隐藏" shortcut={formatShortcut(shortcuts.toggleChat)}><button aria-label={independentContext ? "隐藏对话" : "隐藏 AI 写作助手"} onClick={hide} type="button"><Minus aria-hidden="true" size={18}/></button></ControlHint>
    </div>
    {headerControls}
    <div className="agent-header-title">
    <ConversationHeaderTitle key={conversationRename?.conversationId ?? "pending"} title={conversationTitle ?? ""} {...(conversationRename ? { rename: conversationRename } : {})}/>
    </div>
    <div className="agent-header-trailing">
    <div className="agent-header-actions">
      <ControlHint content={pinned ? "取消置顶，恢复自动收起" : "置顶聊天窗，停止自动收起"}><button className="agent-pin" aria-label={pinned ? "取消置顶聊天窗" : "置顶聊天窗"} aria-pressed={pinned} onClick={() => setPinned(value => !value)} type="button"><Pin aria-hidden="true" fill={pinned ? "currentColor" : "none"}/></button></ControlHint>
      {(childTasks.length > 0 || completedGoals.length > 0) && <ControlHint wrap content={allSubagentsOpen ? "" : "概览面板"}><UiPopover
        open={allSubagentsOpen}
        onOpenChange={(nextOpen) => {
          setAllSubagentsOpen(nextOpen);
          if (!nextOpen) setExpandedGoalHistoryId(null);
        }}
        placement="bottom-end"
        gutter={12}
        ariaLabel="概览面板"
        className="agent-subagents-popover"
        triggerRender={<button type="button" aria-label="概览面板" className="agent-subagents-header-trigger" />}
        trigger={<SquareMenu aria-hidden="true" size={16} />}
      >
        <ScrollArea
          className="agent-subagents-popover-scroll"
          viewportRef={overviewScrollRef}
          viewportClassName="agent-subagents-popover-scroll-viewport"
          onViewportScroll={overviewScrollEdges.onScroll}
          viewportProps={{ "data-overflow-top": overviewScrollEdges.top, "data-overflow-bottom": overviewScrollEdges.bottom }}
          style={{ "--agent-popover-max-height": `${popoverMaxHeight}px` } as CSSProperties}
        >
          <div className="agent-subagents-popover-body">
            {childTasks.length > 0 && (
              <div className="agent-overview-section">
                <div className="agent-subagents-popover-header">
                  <span className="agent-subagents-popover-title">子智能体</span>
                  <span className="agent-subagents-popover-count">{childTasks.length}</span>
                </div>
                <div className="agent-subagents-popover-list">
                  {orderedChildTasks.map((task) => {
                    const title = subagentMetaById.get(task.childConversationId.toLowerCase())?.title || "子智能体";
                    const itemContent = (
                      <>
                        <SubagentPopoverStatusIcon status={task.status} />
                        <span className="agent-subagents-popover-label">{title}</span>
                      </>
                    );
                    return onOpenChildTask ? (
                      <button
                        key={task.childConversationId}
                        type="button"
                        className="agent-subagents-popover-item"
                        onClick={() => {
                          setAllSubagentsOpen(false);
                          onOpenChildTask(task.childConversationId);
                        }}
                      >
                        {itemContent}
                      </button>
                    ) : (
                      <div key={task.childConversationId} className="agent-subagents-popover-item static">
                        {itemContent}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {childTasks.length > 0 && completedGoals.length > 0 && (
              <div className="agent-overview-divider" role="separator" />
            )}
            {completedGoals.length > 0 && (
              <div className="agent-overview-section">
                <div className="agent-subagents-popover-header">
                  <span className="agent-subagents-popover-title">已完成目标</span>
                  <span className="agent-subagents-popover-count">{completedGoals.length}</span>
                </div>
                <div className="agent-subagents-popover-list">
                  {completedGoals.map((goal) => {
                    const expanded = expandedGoalHistoryId === goal.id;
                    const completedAt = formatGoalHistoryCompletedAt(goal.completedAtMs);
                    const metaParts = [
                      formatGoalHistoryDuration(goal.timeUsedSeconds),
                      formatGoalHistoryTokens(goal.tokensUsed),
                      ...(goal.continuationCount > 0 ? [`续跑 ${goal.continuationCount} 次`] : []),
                      ...(completedAt ? [completedAt] : []),
                    ];
                    const metaHint = metaParts.join(" · ");
                    return (
                      <ControlHint key={goal.id} content={metaHint}>
                        <button
                          type="button"
                          aria-expanded={expanded}
                          className={`agent-overview-goal-item${expanded ? " expanded" : ""}`}
                          onClick={() => setExpandedGoalHistoryId(current => current === goal.id ? null : goal.id)}
                        >
                          <span className="agent-subagents-popover-status completed" aria-hidden="true">
                            <CircleCheck size={14} />
                          </span>
                          <span className="agent-overview-goal-objective">{goal.objective || "已完成目标"}</span>
                        </button>
                      </ControlHint>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </ScrollArea>
      </UiPopover></ControlHint>}
    </div>
    {contextControls}
    <button aria-label="拖动切换聊天布局" aria-description="向左拖动居中，向右拖动靠右；也可使用左右方向键" className="agent-dock-handle" type="button" {...docking.handleProps}>
      <GripVertical aria-hidden="true"/>
    </button>
    </div>
  </header>
  {resizeSides.map((side) => <ControlHint content={`拖动调整聊天窗宽度（当前：${currentWidth.label}）`} key={side}><div aria-label={`调整${independentContext ? "研究助手" : " AI 写作助手"}${side === "left" ? "左" : "右"}边界`} aria-orientation="vertical" aria-valuemax={maximumWidth} aria-valuemin={minimumWidth} aria-valuenow={currentWidth.value} className={`agent-width-handle ${side}`} onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
            return;
          event.preventDefault();
          adjustWidth(event.key === "ArrowLeft" ? -1 : 1);
        }} role="separator" tabIndex={0}/></ControlHint>)}
  {resizeSides.map((side) => <ControlHint content={`拖动调整聊天窗${side === "left" ? "左" : "右"}上角大小`} key={side}><div aria-label={`调整${independentContext ? "研究助手" : " AI 写作助手"}${side === "left" ? "左" : "右"}上角大小`} className={`agent-corner-handle ${side}`} onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
            return;
          }
          event.preventDefault();
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            adjustWidth(event.key === "ArrowLeft" ? -1 : 1);
          } else {
            adjustHeight(event.key === "ArrowUp" ? 1 : -1);
          }
        }} role="separator" tabIndex={0}/></ControlHint>)}
  <div ref={messagesRef} aria-live="polite" className="agent-messages" data-follow-bottom={awayFromBottom ? "false" : "true"}>
    <div ref={transcriptContentRef} className="agent-transcript">
    {historyHeader}
    <AgentCanvasNavigationFailure />
    {searchNavigation.feedback && <p role="status">{searchNavigation.feedback}</p>}
    {messages.length === 0 && !hasPendingSubmission && !isRunning && !historyReady && !historyError
        ? <div className="space-y-5 px-2 py-4" role="status" aria-busy="true" aria-label="正在读取对话历史">
      <span className="sr-only">正在读取对话历史…</span>
      <div className="ml-auto w-[62%] max-w-[360px] space-y-2 rounded-2xl border border-border bg-muted/45 px-4 py-3" aria-hidden="true">
        <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
        <Skeleton aria-hidden="true" className="h-3.5 w-3/4 rounded-md" />
      </div>
      <div className="space-y-2.5 pr-6" aria-hidden="true">
        <Skeleton aria-hidden="true" className="h-3.5 w-[92%] rounded-md" />
        <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
        <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md" />
        <div className="mt-3 flex items-center gap-2.5 rounded-xl border border-border bg-background/70 px-3 py-2.5">
          <Skeleton aria-hidden="true" className="size-4 shrink-0 rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-44 rounded-md" />
        </div>
      </div>
      <div className="ml-auto w-[46%] max-w-[260px] rounded-2xl border border-border bg-muted/45 px-4 py-2.5" aria-hidden="true">
        <Skeleton aria-hidden="true" className="h-3.5 w-5/6 rounded-md" />
      </div>
      <div className="space-y-2 pr-10" aria-hidden="true">
        <Skeleton aria-hidden="true" className="h-3.5 w-[88%] rounded-md" />
        <Skeleton aria-hidden="true" className="h-3.5 w-2/3 rounded-md" />
      </div>
    </div>
        : null}
    {messages.length === 0 && !hasPendingSubmission && !isRunning && historyReady && !historyError
        ? <div className="agent-welcome">
      <MessageCircle aria-hidden="true" size={25}/>
      <strong>研究助手为您服务</strong>
    </div>
        : null}
    <AgentTranscript messages={messages} isRunning={isRunning} activeTaskKind={activeTaskKind} thinkingStartedAtMs={thinkingStartedAtMs} resourceGateways={resourceGateways} commandActivities={inputResources.commandActivities} readMessageData={readMessageData} turnAttachment={turnAttachment} turnFeedback={turnFeedback} turnAttachmentPaths={turnAttachmentPaths} messageExtras={messageExtras} messageActions={messageActions} matchedId={searchNavigation.matchedId} searchMessageId={searchTarget?.messageId} searchTarget={searchTarget} conversationScopeKey={activeConversationId} hasEarlierTurns={hasEarlierTurns} loadingEarlier={loadingEarlier} onLoadEarlier={onLoadEarlier}/>
    {runningChildTasks.length > 0 && <div className="agent-running-subagents">
      <UiPopover
        open={runningSubagentsOpen}
        onOpenChange={setRunningSubagentsOpen}
        placement="top-start"
        ariaLabel="运行中的子智能体"
        className="agent-subagents-popover"
        triggerRender={<button type="button" className="agent-running-subagents-trigger" />}
        trigger={<Shimmer active>{runningChildTasks.length} 个子智能体运行中</Shimmer>}
      >
        <ScrollArea
          className="agent-subagents-popover-scroll"
          viewportRef={runningScrollRef}
          viewportClassName="agent-subagents-popover-scroll-viewport"
          onViewportScroll={runningScrollEdges.onScroll}
          viewportProps={{ "data-overflow-top": runningScrollEdges.top, "data-overflow-bottom": runningScrollEdges.bottom }}
          style={{ "--agent-popover-max-height": `${popoverMaxHeight}px` } as CSSProperties}
        >
          <div className="agent-subagents-popover-body">
            <div className="agent-subagents-popover-header">
              <span className="agent-subagents-popover-title">子智能体</span>
            </div>
            <div className="agent-subagents-popover-list">
              {runningChildTasks.map((task) => {
                const title = subagentMetaById.get(task.childConversationId.toLowerCase())?.title || "子智能体";
                const itemContent = (
                  <>
                    <SubagentPopoverStatusIcon status={task.status} />
                    <span className="agent-subagents-popover-label">{title}</span>
                  </>
                );
                return onOpenChildTask ? (
                  <button
                    key={task.childConversationId}
                    type="button"
                    className="agent-subagents-popover-item"
                    onClick={() => {
                      setRunningSubagentsOpen(false);
                      onOpenChildTask(task.childConversationId);
                    }}
                  >
                    {itemContent}
                  </button>
                ) : (
                  <div key={task.childConversationId} className="agent-subagents-popover-item static">
                    {itemContent}
                  </div>
                );
              })}
            </div>
          </div>
        </ScrollArea>
      </UiPopover>
    </div>}
    {historyActions}
    {typeof submissionControls === "function" ? submissionControls({
      contextScope,
      ...(effectiveGoalMode ? { goalMode: true } : {}),
      includeSourceRetrieval: effectiveSourceRetrieval,
      ...(modelSelection ? { modelSelection } : {}),
    }) : submissionControls}
    </div>
    <ReturnToBottomButton visible={returnButton.visible} running={isRunning} onClick={() => {
      returnToBottom();
      returnButton.hide();
    }}/>
  </div>
  <AgentMessageSelectionAction root={messagesRef} enabled={open && !composerDisabled && !inputDisabled && !isSubmitting} scope={sendScope} onAdd={(text, comment, { focusComposer }) => {
        inputResources.changeDraft({
          ...inputResources.draft,
          evidence: [...(inputResources.draft.evidence ?? []), {
              type: "annotation",
              title: "对话选段",
              text,
              comment,
            }],
        });
        if (focusComposer)
          composerRef.current?.focus();
      }}/>
  <div className="agent-composer-area">
    <div className="agent-composer-accessory">
    {typeof composerAccessory === "function" ? composerAccessory({
      contextScope,
      ...(effectiveGoalMode ? { goalMode: true } : {}),
      includeSourceRetrieval: effectiveSourceRetrieval,
      ...(modelSelection ? { modelSelection } : {}),
    }) : composerAccessory}
    </div>
  {(approvalConversationId ?? resourceScope?.conversationId) && (
    <AgentApprovalQueue
      conversationId={(approvalConversationId ?? resourceScope?.conversationId)!}
      active={isRunning || runningChildTasks.length > 0}
      includePluginTools={!conversationPending}
      {...(pluginToolApprovalGateway === undefined ? {} : { pluginToolGateway: pluginToolApprovalGateway })}
      {...(resourceGateways?.systemDocuments ? { systemDocumentGateway: resourceGateways.systemDocuments } : {})}
      {...(conversationBootstrap ? {
        skipInitialFetch: conversationBootstrap.skipInitialFetch,
        initialPluginToolApprovals: conversationBootstrap.pendingPluginToolApprovals,
        initialSystemDocumentApprovals: conversationBootstrap.pendingSystemDocumentApprovals,
      } : {})}
    />
  )}
  <form className="agent-composer agent-reference-anchor" onSubmit={submit} onKeyDownCapture={event => {
        if (event.target instanceof HTMLElement && event.target.closest(".annotation-comment-editor")) {
          return;
        }
        if (composerDisabled || inputDisabled || isSubmitting)
          return;
        inputResources.historyKeyDown(event);
      }}>
    {inputResources.menu}{inputResources.warning && <p role="alert">{inputResources.warning}</p>}
    <AgentComposerInputState preparingText={preparingText} {...(queuePreparation?.status === "recovery" && queuePreparation.onRecover
      ? {
        action: {
          label: "处理消息",
          onClick: queuePreparation.onRecover,
          disabled: queuePreparation.recoveryDisabled ?? false,
        },
      } : {})}><AgentComposerTextInput aria-label={independentContext ? "给研究助手发送消息" : "给 AI 写作助手发送消息"} onChange={inputResources.change} onKeyDown={onComposerKeyDown} disabled={composerDisabled || inputDisabled || isSubmitting} placeholder={preparingText ?? (composerDisabled && !suppressPreparing ? "准备中……" : "有什么可以帮您")} key={draftResources?.draft().queuePlacement?.input.inputId ?? "new"} inputRef={composerRef} rows={2} draft={inputResources.draft} onDraftChange={inputResources.changeDraft} onCaretChange={inputResources.update} {...(resourceGateways ? { gateways: resourceGateways } : {})} {...(resourceScope ? { scope: resourceScope } : {})}/></AgentComposerInputState>
    <div className="agent-composer-footer">
    <AgentComposerAddMenu onReferenceSelect={inputResources.select} {...(resourceScope ? { resourceScope } : {})} {...(resourceGateways ? { resourceGateways } : {})} {...(activePath === undefined ? {} : { activePath })} contextScope={contextScope} disabled={composerDisabled || isSubmitting || disabledReason !== undefined} goalMode={effectiveGoalMode} goalModeAllowed={effectiveGoalModeAllowed} sourceRetrievalAvailable={sourceRetrievalAvailable} includeSourceRetrieval={effectiveSourceRetrieval} onContextScopeChange={(nextScope) => {
        contextScopeWasChosenRef.current = true;
        setContextScope(nextScope);
      }} onGoalModeChange={setGoalMode} onIncludeSourceRetrievalChange={setIncludeSourceRetrieval} webAccessEnabled={webAccess.effectiveEnabled} webAccessOverridden={webAccess.effectiveOverride !== "inherit"} onWebAccessToggle={webAccess.toggle}/>
    <AgentComposerActiveOptions goalMode={effectiveGoalMode} includeSourceRetrieval={effectiveSourceRetrieval} onClearSourceRetrieval={() => setIncludeSourceRetrieval(false)} onClearGoal={() => setGoalMode(false)}/>
    <AgentContextControl {...(visibleContextUsage === undefined ? {} : { usage: visibleContextUsage })}/>
    <div className="agent-composer-tools">
      <AgentModelControl disabled={isRunning || inputDisabled} conversationId={activeConversationId} conversationPending={conversationPending} {...(conversationLastModel === undefined ? {} : { conversationLastModel })} {...(independentContext ? { route: "research_chat", label: "选择研究助手模型" } : {})} {...(modelGateway === undefined ? {} : { gateway: modelGateway })} onSelection={setModelSelection}/>
      <SpeechInputButton disabled={composerDisabled || isSubmitting || disabledReason !== undefined || steeringPending} onChange={inputResources.change} onStateChange={setSpeechInputState} value={inputResources.value}/>
    </div>
    <div className="agent-composer-primary">
      {onCancelSending && (isSubmitting || cancelSendingPending)
        ? <button aria-label="停止发送" aria-busy={cancelSendingPending || undefined} className="agent-send agent-stop" data-action="cancel-send" disabled={cancelSendingPending} onClick={onCancelSending} type="button"><Square aria-hidden="true"/></button>
        : isRunning && !hasDraft
          ? <button aria-label="停止生成" className="agent-send agent-stop" data-action="stop" disabled={onCancel === undefined} onClick={onCancel} type="button"><Square aria-hidden="true"/></button>
          : <button aria-label="发送消息" aria-busy={isSubmitting || undefined} className="agent-send" data-action="send" disabled={isSubmitting || (queueDraftEditing ? !canQueue : taskActive ? !canQueue && (!!onQueue || !canSteer) : !canSubmit)} type="submit"><ArrowUp aria-hidden="true"/></button>}
    </div>
    </div>
  </form>
  </div>
  </Dialog>}</SubagentOpenContext.Provider>;
}
