import { Fragment, memo, useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import type { AgentTaskKind } from "@research-assistant/core/agent";
import { AgentMessageData, type ReadMessageData } from "../../../public/agentPresentation/AgentMessageData";
import { AgentMessageCopyButton } from "../../../public/agentPresentation/AgentMessageCopyButton";
import { AgentFailureMessage } from "../../../public/agentPresentation/AgentFailureMessage";
import { AgentChildCreationRecovery } from "../../../public/agentPresentation/AgentChildCreationRecovery";
import { AgentUserMessage, AgentUserMessageEvidence } from "../../../public/agentPresentation/AgentUserMessage";
import { AgentUserMessageScope } from "../../../public/agentPresentation/AgentUserMessageScope";
import { AgentTextChangeCard, textPatchTargets } from "../../../public/agentPresentation/AgentTextChangeCard";
import { AgentTurnChangeSummary } from "../../../public/agentChanges";
import type { AgentResourceGateways } from "../../../public/agentContext/agentResourceGateways";
import { AgentCompactionActivity, type AgentCompactionRecord } from "../../../public/agentPresentation/AgentCompactionActivity";
import { useDeveloperMode } from "../../../public/settings";
import { AgentActivityGroup, type AgentActivityProps } from "./AgentActivity";
import { AgentMarkdown } from "./AgentMarkdown";
import { assistantMetadataIds } from "./AgentMessageMetadata";
import type { AgentMessageView } from "./AgentMessageView";
import { AgentTurn, type AgentTurnPart } from "./AgentTurn";
import { AgentReasoningSummary } from "./AgentReasoningSummary";
import { AgentReconnectActivity } from "./AgentReconnectActivity";
import { useTranscriptWindow } from "./useTranscriptWindow";
import { TranscriptDisclosureState } from "./TranscriptDisclosureState";
import type { AgentMessageSearchTarget } from "../../../public/agentPresentation/useMessageSearchTarget";
import { MarkdownRenderScope } from "../markdown/MarkdownRenderScope";

interface TranscriptProps {
  readonly searchTarget?: AgentMessageSearchTarget | null | undefined;
  readonly resourceGateways?: AgentResourceGateways | undefined;
  readonly messages: readonly AgentMessageView[];
  readonly readMessageData?: ReadMessageData | undefined;
  readonly isRunning: boolean;
  /** A durable task may be active before its first item (for example PreCompact). */
  readonly activeTaskKind?: AgentTaskKind | undefined;
  readonly thinkingStartedAtMs?: number | undefined;
  readonly turnAttachment?: ((turnId: string) => ReactNode) | undefined;
  readonly turnFeedback?: ((turnId: string) => ReactNode) | undefined;
  /** Only file paths confirmed in the displayed attachment suppress duplicate receipts. */
  readonly turnAttachmentPaths?: ((turnId: string) => ReadonlySet<string>) | undefined;
  readonly messageExtras?: ((message: AgentMessageView) => ReactNode) | undefined;
  readonly messageActions?: ((messageId: string) => ReactNode) | undefined;
  readonly matchedId?: string | undefined;
  readonly searchMessageId?: string | undefined;
  readonly commandActivities?: readonly AgentCompactionRecord[] | undefined;
  readonly conversationScopeKey?: string | null | undefined;
  readonly hasEarlierTurns?: boolean | undefined;
  readonly loadingEarlier?: boolean | undefined;
  readonly onLoadEarlier?: (() => Promise<boolean> | void) | undefined;
}

interface Turn {
  readonly id: string;
  readonly messages: AgentMessageView[];
}
type TimelineEntry = {
  readonly kind: "message";
  readonly message: AgentMessageView;
} | {
  readonly kind: "reasoning-summary";
  readonly message: AgentMessageView;
} | {
  readonly kind: "context-compaction";
  readonly message: AgentMessageView;
} | {
  readonly kind: "reconnect";
  readonly retries: readonly RetryEntry[];
  readonly reconnecting: boolean;
  readonly attempt: number | undefined;
} | {
  readonly kind: "activity-group";
  readonly items: ToolMessage[];
};
type RetryEntry = NonNullable<AgentMessageView["reconnectHistory"]>[number];
type ToolMessage = AgentMessageView & {
  readonly kind: "tool-call" | "tool-result";
};

function isToolMessage(message: AgentMessageView): message is ToolMessage {
  return message.kind === "tool-call" || message.kind === "tool-result";
}

function turns(messages: readonly AgentMessageView[]): Turn[] {
  const result: Turn[] = [];
  for (const message of messages) {
    const previous = result.at(-1);
    // Durable turn identity keeps Steer inside its original turn. Legacy
    // messages use user boundaries, matching the existing footer projection.
    const id = message.turnId ?? (!previous || message.role === "user" ? `legacy:${message.id}` : previous.id);
    if (previous?.id === id) {
      previous.messages.push(message);
    } else {
      result.push({ id, messages: [message] });
    }
  }
  return result;
}

function timelineEntries(input: readonly AgentMessageView[], retries: readonly RetryEntry[], reconnecting: boolean, reconnectAttempt: number | undefined, finalIds: ReadonlySet<string>): TimelineEntry[] {
  const messages = input.filter(message =>
    message.kind !== "reconnect-anchor"
    && !(isToolMessage(message) && message.toolName === "research_wait_agent"),
  );
  const retryPositions = new Map<number, RetryEntry[]>();
  for (const retry of retries) {
    let boundary = 0, known = false;
    for (const [index, message] of messages.entries()) {
      if (retry.failedSeq !== undefined && message.createdSeq !== undefined) {
        known = true;
        if (message.createdSeq <= retry.failedSeq)
          boundary = index + 1;
      } else if (retry.attemptIndex !== undefined && message.attemptIndex !== undefined) {
        known = true;
        if (message.attemptIndex <= retry.attemptIndex)
          boundary = index + 1;
      }
    }
    // Legacy hand-built messages lack sequence evidence; keep the record in
    // the process rather than inventing a precise earlier position.
    if (!known) {
      const failure = messages.findIndex(message => message.failure);
      boundary = failure < 0 ? messages.length : failure;
    }
    const bucket = retryPositions.get(boundary) ?? [];
    bucket.push(retry);
    retryPositions.set(boundary, bucket);
  }
  const result: TimelineEntry[] = [];
  const pendingCalls = new Map<string, Extract<TimelineEntry, {
    kind: "activity-group";
  }>>();
  function insertRetries(position: number): void {
    const retriesAtPosition = retryPositions.get(position);
    if (retriesAtPosition?.length) {
      // A late tool result must not be folded into a group before the failure.
      pendingCalls.clear();
      result.push({
        kind: "reconnect",
        retries: retriesAtPosition,
        reconnecting: reconnecting && retriesAtPosition.at(-1) === retries.at(-1),
        attempt: reconnectAttempt,
      });
    }
  }
  for (const [index, message] of messages.entries()) {
    insertRetries(index);
    const previous = result.at(-1);
    // A receipt arriving after an independently rendered final must stay after it.
    if (finalIds.has(message.id))
      pendingCalls.clear();
    if (message.kind === "context-compaction") {
      result.push({ kind: "context-compaction", message });
    } else if (message.kind === "reasoning-summary") {
      result.push({ kind: "reasoning-summary", message });
    } else if (!isToolMessage(message)) {
      result.push({ kind: "message", message });
    } else {
      // Model commentary may separate a call from its durable receipt. Keep
      // the receipt with its owning call without moving the commentary.
      const owner = message.kind === "tool-result" && message.toolCallId !== undefined
        ? pendingCalls.get(message.toolCallId) : undefined;
      const group = owner ?? (previous?.kind === "activity-group" ? previous : undefined)
        ?? { kind: "activity-group" as const, items: [] };
      if (!owner && group !== previous)
        result.push(group);
      group.items.push(message);
      if (message.toolCallId !== undefined) {
        if (message.kind === "tool-call") {
          pendingCalls.set(message.toolCallId, group);
        } else if (owner)
          pendingCalls.delete(message.toolCallId);
      }
    }
  }
  insertRetries(messages.length);
  return result;
}

function activityProps(message: ToolMessage, laterResult?: ToolMessage): AgentActivityProps {
  return {
    content: message.content,
    ...(message.toolCallId === undefined ? {} : { callId: message.toolCallId }),
    ...(message.turnFinished === undefined ? {} : { turnFinished: message.turnFinished }),
    ...(message.interrupted === undefined ? {} : { interrupted: message.interrupted }),
    ...(message.toolError === undefined ? {} : { error: message.toolError }),
    ...(message.toolName === undefined ? {} : { name: message.toolName }),
    ...(message.streaming === undefined ? {} : { streaming: message.streaming }),
    ...(laterResult && !laterResult.streaming ? {
      laterResult: laterResult.toolError ? "error" as const : laterResult.interrupted ? "interrupted" as const : "success" as const,
    } : {}),
    type: message.kind,
  };
}

function messageTimestamp(message: AgentMessageView): Date | undefined {
  const value = message.createdAt === undefined ? undefined : new Date(message.createdAt);
  return value !== undefined && !Number.isNaN(value.getTime()) ? value : undefined;
}

function formatMessageTimestamp(timestamp: Date, now = new Date()): string {
  const sameDay = timestamp.getFullYear() === now.getFullYear()
    && timestamp.getMonth() === now.getMonth() && timestamp.getDate() === now.getDate();
  const timeOptions: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  };
  return new Intl.DateTimeFormat("en-US", sameDay ? timeOptions
    : {
      ...timeOptions,
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(timestamp);
}
const EMPTY_COMMAND_ACTIVITIES: readonly AgentCompactionRecord[] = [];

function sameActivityItems(before: readonly AgentActivityProps[], after: readonly AgentActivityProps[]): boolean {
  return before.length === after.length && before.every((item, index) => {
    const next = after[index]!;
    return item.callId === next.callId && item.content === next.content && item.name === next.name && item.type === next.type
      && item.error === next.error && item.streaming === next.streaming && item.turnFinished === next.turnFinished
      && item.interrupted === next.interrupted && item.laterResult === next.laterResult && item.showErrorHint === next.showErrorHint;
  });
}

interface ActivityRecordProps {
  readonly disclosureId: string;
  readonly rawMessages: readonly ToolMessage[];
  readonly items: readonly AgentActivityProps[];
  readonly developerMode: boolean;
  readonly readMessageData?: ReadMessageData | undefined;
  readonly extras?: ReactNode;
  readonly actions?: ReactNode;
  readonly streaming: boolean;
}

/** Memoize activity records including developer-mode headerActions so parent
 * re-renders never defeat AgentActivityGroup's memoization. */
const ActivityRecord = memo(function ActivityRecord({ disclosureId, rawMessages, items, developerMode, readMessageData, extras, actions, streaming }: ActivityRecordProps): React.JSX.Element {
  const headerActions = useMemo(
    () => developerMode ? <AgentMessageData messages={rawMessages} read={readMessageData}/> : undefined,
    [developerMode, rawMessages, readMessageData],
  );
  return <section aria-label="工具活动" className="agent-activity-record" data-agent-activity-record>
    <div className="agent-message-bubble">
      <AgentActivityGroup disclosureId={disclosureId} items={items} headerActions={headerActions}/>
      {extras}
    </div>
    {!streaming && actions ? <div className="agent-activity-actions" data-agent-message-actions>{actions}</div> : null}
  </section>;
}, (before, after) => before.disclosureId === after.disclosureId
  && before.developerMode === after.developerMode
  && before.readMessageData === after.readMessageData
  && before.streaming === after.streaming
  && before.extras === after.extras
  && before.actions === after.actions
  && sameActivityItems(before.items, after.items)
  && (!after.developerMode || (before.rawMessages.length === after.rawMessages.length
    && before.rawMessages.every((message, index) => message === after.rawMessages[index]))));

function renderMessageMetadata(message: AgentMessageView, readMessageData?: ReadMessageData | undefined, messageActions?: ((messageId: string) => ReactNode) | undefined): ReactNode {
  const createdAt = messageTimestamp(message);
  const timestamp = createdAt && <time className="agent-message-time" dateTime={createdAt.toISOString()}>{formatMessageTimestamp(createdAt)}</time>;
  return <div className="agent-message-meta">
    {message.role === "user" && timestamp}
    <div className="agent-message-actions" data-agent-message-actions>
    <AgentMessageData messages={[message]} read={readMessageData} className="agent-message-copy"/>
    <AgentMessageCopyButton className="agent-message-copy" value={message.content} messageId={message.role === "user" ? message.id : undefined}/>{messageActions?.(message.id)}
    </div>
    {message.role === "assistant" && timestamp}
  </div>;
}

interface TranscriptTurnRowProps {
  readonly turn: Turn;
  readonly latest: boolean;
  readonly isRunning: boolean;
  readonly activeTaskKind?: AgentTaskKind | undefined;
  readonly thinkingStartedAtMs?: number | undefined;
  readonly metadataIds: ReadonlySet<string>;
  readonly latestResponseId?: string | undefined;
  readonly developerMode: boolean;
  readonly disclosures: Map<string, boolean>;
  readonly matchedId?: string | undefined;
  readonly searchMessageId?: string | undefined;
  readonly readMessageData?: ReadMessageData | undefined;
  readonly resourceGateways?: AgentResourceGateways | undefined;
  readonly turnAttachment?: ((turnId: string) => ReactNode) | undefined;
  readonly turnFeedback?: ((turnId: string) => ReactNode) | undefined;
  readonly turnAttachmentPaths?: ((turnId: string) => ReadonlySet<string>) | undefined;
  readonly messageExtras?: ((message: AgentMessageView) => ReactNode) | undefined;
  readonly messageActions?: ((messageId: string) => ReactNode) | undefined;
  readonly turnCommandActivities: readonly AgentCompactionRecord[];
}

const TranscriptTurnRow = memo(function TranscriptTurnRow({ turn, latest, isRunning, activeTaskKind, thinkingStartedAtMs, metadataIds, latestResponseId, developerMode, disclosures, matchedId, searchMessageId, readMessageData, resourceGateways, turnAttachment, turnFeedback, turnAttachmentPaths, messageExtras, messageActions, turnCommandActivities }: TranscriptTurnRowProps): React.JSX.Element {
  const handleExpandedChange = useCallback((open: boolean) => {
    disclosures.set(turn.id, open);
  }, [disclosures, turn.id]);
  const last = turn.messages.at(-1);
  const finished = last?.turnFinished ?? (!isRunning || !latest);
  const running = !finished && latest;
  const outcome = turn.messages.find((message) => message.turnOutcome !== undefined)?.turnOutcome;
  const aborted = !running && (outcome === "canceled" || outcome === "interrupted");
  const prompt = turn.messages[0]?.role === "user" ? turn.messages[0] : undefined;
  const feedback = turn.messages.filter((message) => message.role === "assistant");
  const text = feedback.filter((message) => !message.kind);
  const candidate = text.at(-1);
  const finals = text.filter(message => message.failure || (message.phase === "finalAnswer" && message.content.trim()));
  const lastVisibleMessage = [...turn.messages].reverse().find(message =>
    message.kind !== "reconnect-anchor"
    && !(isToolMessage(message) && message.toolName === "research_wait_agent"),
  );
  // Legacy/unknown samples retain their last-message fallback, and an active
  // trailing untagged reply starts in the final slot so turn completion never
  // remounts AgentMarkdown. Known native commentary is never promoted.
  if (finals.length === 0 && candidate && candidate.phase === undefined
    && (finished || (!!candidate.content.trim() && candidate === lastVisibleMessage))) {
    finals.push(candidate);
  }
  const finalIds = new Set(finals.map(message => message.id));
  const processMessages = turn.messages.filter((message) => message !== prompt && !finalIds.has(message.id));
  const reconnectHistory = turn.messages.find(message => message.reconnectHistory !== undefined)?.reconnectHistory ?? [];
  const reconnecting = running && turn.messages.some(message => message.reconnecting);
  const reconnectAttempt = turn.messages.find(message => message.reconnectAttempt !== undefined)?.reconnectAttempt;
  const manualCompaction = turn.messages.some(message => message.taskKind === "compact")
    || (turn.id === "pending" && activeTaskKind === "compact");
  const compactOnlyProcess = manualCompaction && processMessages.every(message => message.kind === "context-compaction");
  const hasProcess = !compactOnlyProcess && (reconnectHistory.length > 0 || feedback.some((message) => message.kind !== undefined && message.kind !== "reconnect-anchor")
    || text.filter(message => !finalIds.has(message.id)).length > 1
    || text.some(message => !finalIds.has(message.id) && !!message.content.trim()
      && (message.phase === "commentary" || message.phase === "reasoning")));
  const calls = feedback.filter((message) => message.kind === "tool-call");
  const results = feedback.filter((message) => message.kind === "tool-result" && !message.streaming);
  const toolResultsByCallId = new Map<string, ToolMessage>();
  for (const message of turn.messages) {
    if (message.kind === "tool-result" && message.toolCallId !== undefined && !toolResultsByCallId.has(message.toolCallId)) {
      toolResultsByCallId.set(message.toolCallId, message as ToolMessage);
    }
  }
  // One summary per owning turn; tool receipts stay in the process journal.
  // Later results for the same path replace earlier target statuses.
  const patchResults = results.filter(message => message.toolName === "research_apply_patch");
  const fileAttachment = finished ? turnAttachment?.(turn.id) : null;
  const coveredFilePaths = fileAttachment ? turnAttachmentPaths?.(turn.id) : undefined;
  const targets = [...new Map(patchResults.flatMap(message => textPatchTargets(message.content)).map(target => [target.path, target])).values()]
    .filter(target => !coveredFilePaths?.has(target.path) || target.status !== "applied" || !!target.structuredResource || !!target.changeId);
  const conversationId = patchResults.find(message => message.conversationId)?.conversationId;
  const attachment = finished ? <AgentTurnChangeSummary key={turn.id}>{fileAttachment}{targets.some(target => target.status !== "failed") && <AgentTextChangeCard content={JSON.stringify({ targets })} {...(conversationId ? { conversationId } : {})}/>}</AgentTurnChangeSummary> : null;
  const toolPending = calls.some((call) => call.toolCallId === undefined
    ? call.streaming || results.length < calls.length
    : !results.some((result) => result.toolCallId === call.toolCallId));
  const pendingCompaction = turn.messages.some(message => message.kind === "context-compaction"
    && message.compaction?.windowId == null && !message.interrupted);
  const streamingVisibleFeedback = feedback.some((message) => message.streaming
    && (message.kind !== undefined || !!message.content.trim()));
  const thinking = running && !manualCompaction && !pendingCompaction && finals.length === 0
    && !toolPending && !streamingVisibleFeedback;
  const startedAtMs = turn.messages.find((message) => message.turnStartedAtMs !== undefined)?.turnStartedAtMs
    ?? (running ? thinkingStartedAtMs : undefined);
  const finishedAtMs = turn.messages.find((message) => message.turnFinishedAtMs !== undefined)?.turnFinishedAtMs;
  const orderedMessages = turn.messages.filter(message => message !== prompt);
  const entries = timelineEntries(orderedMessages, reconnectHistory, reconnecting, reconnectAttempt, finalIds);
  const footerIndex = entries.findIndex(entry => entry.kind === "message" && entry.message.role === "assistant" && metadataIds.has(entry.message.id));
  const feedbackNode = turnFeedback?.(turn.id);
  const footerEntry = footerIndex >= 0 && (footerIndex < entries.length - 1 || feedbackNode) ? entries[footerIndex] : undefined;
  const deferredMessage = footerEntry?.kind === "message" ? footerEntry.message : undefined;
  function render(entry: TimelineEntry, entryAttachment?: ReactNode, deferredMetadataId?: string): ReactNode {
    if (entry.kind === "reconnect") {
      return <AgentReconnectActivity key={entry.retries[0]?.attemptId} retries={entry.retries} reconnecting={entry.reconnecting} attempt={entry.attempt}/>;
    }
    const message = entry.kind === "activity-group" ? entry.items[0] : entry.message;
    if (!message)
      return null;
    if (entry.kind === "context-compaction") {
      return <AgentCompactionActivity key={message.id} message={message} read={readMessageData}/>;
    }
    if (entry.kind === "reasoning-summary") {
      return <AgentReasoningSummary key={message.id} message={message} read={readMessageData} matched={matchedId === message.id || searchMessageId === message.id}/>;
    }
    const streaming = entry.kind === "activity-group" ? entry.items.some((item) => item.streaming) : Boolean(message.streaming);
    if (entry.kind === "activity-group") {
      const groupResultCallIds = new Set<string>();
      for (const item of entry.items) {
        if (item.kind === "tool-result" && item.toolCallId !== undefined) {
          groupResultCallIds.add(item.toolCallId);
        }
      }
      const items = entry.items.map(item => {
        const later = item.kind === "tool-call" && item.toolCallId !== undefined && !groupResultCallIds.has(item.toolCallId)
          ? toolResultsByCallId.get(item.toolCallId) : undefined;
        return activityProps(item, later);
      });
      return <ActivityRecord key={message.id} disclosureId={message.id} rawMessages={entry.items} items={items} developerMode={developerMode} readMessageData={readMessageData} extras={messageExtras?.(message)} actions={messageActions?.(entry.items.at(-1)?.id ?? message.id)} streaming={streaming}/>;
    }
    return <AgentUserMessageScope key={message.renderKey ?? message.id} message={message} read={readMessageData}><article className={`agent-message ${message.role}${message.failure ? " failure" : ""}${matchedId === message.id ? " search-match" : ""}`} key={message.renderKey ?? message.id} data-agent-message-id={message.id} data-deferred-response-owner={message.id === deferredMetadataId ? "true" : undefined} data-latest-response={message.role === "assistant" && message.id === latestResponseId ? "true" : undefined} {...(message.failure ? { role: "alert" } : {})} tabIndex={-1}>
    {message.role === "user" && !message.failure && <AgentUserMessageEvidence message={message} read={readMessageData}/>}
    <div className="agent-message-bubble" data-selectable-text>
    {message.childCreationRecovery?.length ? message.childCreationRecovery.map(identity => <AgentChildCreationRecovery key={identity.callId} identity={identity} failureStage={identity.failureStage} diagnosticText={message.failureDiagnosticText} embedded/>)
        : message.failure ? <AgentFailureMessage message={message}/> : message.role === "assistant"
          ? <AgentMarkdown value={message.content} {...(message.streaming === undefined ? {} : { streaming: message.streaming })}/>
          : <AgentUserMessage message={message} read={readMessageData} gateways={resourceGateways} reveal={matchedId === message.id || searchMessageId === message.id}/>}
    {messageExtras?.(message)}
    {entryAttachment}
    </div>
    {!streaming && message.id !== deferredMetadataId && (message.role === "user" || metadataIds.has(message.id)) && renderMessageMetadata(message, readMessageData, messageActions)}
  </article></AgentUserMessageScope>;
  }
  const timeline: AgentTurnPart[] = [];
  let processNodes: ReactNode[] = [];
  let previousFinal = "start";
  const flushProcess = () => {
    if (processNodes.length) {
      timeline.push({
        kind: "process",
        key: `process:${previousFinal}`,
        content: processNodes,
      });
    }
    processNodes = [];
  };
  for (const entry of entries) {
    if (entry.kind === "message" && finalIds.has(entry.message.id)) {
      flushProcess();
      const key = entry.message.renderKey ?? entry.message.id;
      timeline.push({
        kind: "final",
        key,
        content: render(entry, entry.message.id === finals.at(-1)?.id ? attachment : undefined, deferredMessage?.id),
      });
      previousFinal = key;
    } else {
      processNodes.push(render(entry, undefined, deferredMessage?.id));
    }
  }
  flushProcess();
  const deferredFooter = deferredMessage
    ? <div className="agent-message assistant" data-deferred-response-footer="true" data-latest-response={deferredMessage.id === latestResponseId ? "true" : undefined}>{renderMessageMetadata(deferredMessage, readMessageData, messageActions)}</div>
    : null;
  const trailingAttachment = finished && finals.length === 0 ? attachment : null;
  // Final slots retain the projection's retry identity at every keyed level;
  // an item-ID wrapper would remount the correctly keyed inner message.
  return <div data-transcript-row={turn.id}><TranscriptDisclosureState scope={turn.id} states={disclosures}>
    {prompt && render({ kind: "message", message: prompt })}
    <AgentTurn initialExpanded={disclosures.get(turn.id)} onExpandedChange={handleExpandedChange} turnId={turn.id} running={running} aborted={aborted} failed={outcome === "failed" || turn.messages.some(message => message.failure)} hasProcess={hasProcess} thinking={thinking} reconnecting={reconnecting} startedAtMs={startedAtMs} finishedAtMs={finishedAtMs} searchMessageId={searchMessageId ?? matchedId} timeline={timeline} finalMessage={null} footer={<>{feedbackNode}{!trailingAttachment && deferredFooter}</>}>
    </AgentTurn>
    {trailingAttachment}
    {trailingAttachment && deferredFooter}
    <AgentCompactionActivity records={turnCommandActivities}/>
    </TranscriptDisclosureState></div>;
});

export const AgentTranscript = memo(function AgentTranscript({ searchTarget, messages, isRunning, activeTaskKind, thinkingStartedAtMs, turnAttachment, turnFeedback, turnAttachmentPaths, messageExtras, messageActions, matchedId, searchMessageId, readMessageData, resourceGateways, commandActivities = EMPTY_COMMAND_ACTIVITIES, conversationScopeKey, hasEarlierTurns = false, loadingEarlier = false, onLoadEarlier }: TranscriptProps): React.JSX.Element {
  const metadataIds = useMemo(() => assistantMetadataIds(messages, isRunning), [messages, isRunning]);
  const latestResponseId = useMemo(
    () => messages.filter(message => message.kind !== "reasoning-summary" && message.kind !== "context-compaction" && message.kind !== "reconnect-anchor").at(-1)?.id,
    [messages],
  );
  const { enabled: developerMode } = useDeveloperMode();
  const rounds = useMemo(() => {
    const rows = turns(messages);
    if (isRunning && (!rows.length || rows.at(-1)?.messages.at(-1)?.turnFinished === true)) {
      rows.push({ id: "pending", messages: [] });
    }
    return rows;
  }, [messages, isRunning]);
  const commandActivitiesByTurn = useMemo(() => {
    if (!commandActivities.length)
      return null;
    const messageToTurn = new Map<string, string>();
    for (const turn of rounds) {
      for (const message of turn.messages) {
        messageToTurn.set(message.id, turn.id);
      }
    }
    const grouped = new Map<string, AgentCompactionRecord[]>();
    const unattached: AgentCompactionRecord[] = [];
    for (const record of commandActivities) {
      const turnId = record.afterMessageId !== undefined ? messageToTurn.get(record.afterMessageId) : undefined;
      if (turnId === undefined) {
        unattached.push(record);
      } else {
        const list = grouped.get(turnId) ?? [];
        list.push(record);
        grouped.set(turnId, list);
      }
    }
    return { grouped, unattached };
  }, [rounds, commandActivities]);
  const windowed = useTranscriptWindow(rounds, searchTarget, { scopeKey: conversationScopeKey });
  const disclosures = useRef(new Map<string, boolean>());
  const previousDisclosureScope = useRef<string | null | undefined>(conversationScopeKey);
  if (previousDisclosureScope.current !== conversationScopeKey) {
    previousDisclosureScope.current = conversationScopeKey;
    disclosures.current.clear();
  }
  const earliestRoundId = rounds[0]?.id ?? "";
  const triggeredForEarliestRef = useRef<string | null>(null);
  useEffect(() => {
    if (!hasEarlierTurns || loadingEarlier) {
      return;
    }
    triggeredForEarliestRef.current = null;
  }, [earliestRoundId, hasEarlierTurns, loadingEarlier, conversationScopeKey]);
  useEffect(() => {
    if (!hasEarlierTurns || !onLoadEarlier) {
      return;
    }
    const pane = windowed.body.current?.closest<HTMLElement>(".agent-messages");
    if (!pane) {
      return;
    }
    const maybeLoadEarlier = () => {
      if (loadingEarlier || !hasEarlierTurns) {
        return;
      }
      const key = `${conversationScopeKey ?? ""}:${earliestRoundId}`;
      if (pane.scrollTop <= 240 && triggeredForEarliestRef.current !== key) {
        triggeredForEarliestRef.current = key;
        void onLoadEarlier();
      }
    };
    pane.addEventListener("scroll", maybeLoadEarlier, { passive: true });
    return () => {
      pane.removeEventListener("scroll", maybeLoadEarlier);
    };
  }, [hasEarlierTurns, loadingEarlier, onLoadEarlier, earliestRoundId, conversationScopeKey, windowed.body]);
  return <MarkdownRenderScope>
  {hasEarlierTurns && (
    <div className="agent-transcript-earlier" data-loading-earlier={loadingEarlier ? "true" : "false"}>
      {loadingEarlier ? (
        <span className="agent-transcript-earlier-status" role="status">正在加载更早消息…</span>
      ) : onLoadEarlier ? (
        <button
          type="button"
          className="agent-transcript-load-earlier"
          onClick={() => void onLoadEarlier()}
        >
          加载更早消息
        </button>
      ) : null}
    </div>
  )}
  <AgentCompactionActivity records={commandActivitiesByTurn?.unattached ?? EMPTY_COMMAND_ACTIVITIES}/>
  <div ref={windowed.body} className="agent-transcript-window" data-transcript-scope="turns">
  {windowed.rows.map(({ item: turn, index, gap }) => {
      const latest = index === rounds.length - 1;
      const turnRunning = latest && isRunning;
      const turnMatchedId = matchedId && turn.messages.some(message => message.id === matchedId) ? matchedId : undefined;
      const turnSearchMessageId = searchMessageId && turn.messages.some(message => message.id === searchMessageId) ? searchMessageId : undefined;
      const turnLatestResponseId = latestResponseId && turn.messages.some(message => message.id === latestResponseId) ? latestResponseId : undefined;
      return <Fragment key={turn.id}>
    {gap > 0 && <div aria-hidden="true" style={{ height: gap }}/>}
    <TranscriptTurnRow
      turn={turn}
      latest={latest}
      isRunning={turnRunning}
      activeTaskKind={turnRunning ? activeTaskKind : undefined}
      thinkingStartedAtMs={turnRunning ? thinkingStartedAtMs : undefined}
      metadataIds={metadataIds}
      latestResponseId={turnLatestResponseId}
      developerMode={developerMode}
      disclosures={disclosures.current}
      matchedId={turnMatchedId}
      searchMessageId={turnSearchMessageId}
      readMessageData={readMessageData}
      resourceGateways={resourceGateways}
      turnAttachment={turnAttachment}
      turnFeedback={turnFeedback}
      turnAttachmentPaths={turnAttachmentPaths}
      messageExtras={messageExtras}
      messageActions={messageActions}
      turnCommandActivities={commandActivitiesByTurn?.grouped.get(turn.id) ?? EMPTY_COMMAND_ACTIVITIES}
    />
    </Fragment>;
    })}
  {windowed.bottom > 0 && <div aria-hidden="true" style={{ height: windowed.bottom }}/>}
  </div>
  </MarkdownRenderScope>;
});
