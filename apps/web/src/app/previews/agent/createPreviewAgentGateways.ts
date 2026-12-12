import {
  applyAgentEvents,
  createAgentConversationProjection,
  decodeAgentCatalogPage,
  decodeAgentContextPreview,
  decodeAgentContextState,
  decodeAgentConversationDownload,
  decodeAgentConversationExport,
  decodeAgentDeletionBatchResponse,
  decodeAgentDeletionResponse,
  decodeAgentEvent,
  decodeAgentHistoryResponse,
  decodeAgentHistoryWaitResponse,
  decodeAgentInterruptResponse,
  decodeAgentSearchPage,
  decodeAgentSessionResponse,
  decodeAgentSkillCatalog,
  decodeAgentStartResponse,
  decodeAgentTaskObservationResponse,
  EMPTY_AGENT_CONTEXT,
  type AgentContextConversation,
  type AgentContextPrepareRequest,
  type AgentContextPreview,
  type AgentContextReceipt,
  type AgentContextResource,
  type AgentContextSelection,
  type AgentContextState,
  type AgentConversationActivity,
  type AgentConversationBinding,
  type AgentConversationSummary,
  type AgentEvent,
  type AgentEventPayload,
  type AgentHistoryWaitRequest,
  type AgentHistoryWaitResponse,
  type AgentModelIdentity,
} from "@research-assistant/core/agent";
import type { AgentSessionGateway } from "@research-assistant/data/agent";
import type { AppGateways } from "../../../core/runtime/appGatewayTypes";
import type { AgentContextConfiguration, AgentContextGateway } from "../../../core/services/agentContextGateway";
import type { AiAssistanceGateway } from "../../../core/services/aiAssistanceGateway";
import { MockAgentCommandGateway } from "../../../core/features/agent/MockAgentCommandGateway";
import { MockArchiveReceipts } from "../../../core/features/agent/MockArchiveReceipts";
import { MockCreateBoundReceipts } from "../../../core/features/agent/MockCreateBoundReceipts";
import { MockDeletionReceipts } from "../../../core/features/agent/MockDeletionReceipts";
import { MockRenameReceipts } from "../../../core/features/agent/MockRenameReceipts";
import { createDemoAgentModelGateway } from "./DemoAgentModelGateway";

interface PreviewConversationRecord {
  readonly id: string;
  title: string;
  archived: boolean;
  binding: AgentConversationBinding | null;
  readonly createdAt: string;
  updatedAt: string;
  contextRevision: number;
  contextState: AgentContextState;
  events: AgentEvent[];
}

interface PreparedEntry {
  readonly preview: AgentContextPreview;
  readonly resources: readonly AgentContextResource[];
}

interface ActiveTurn {
  readonly conversationId: string;
  readonly turnId: string;
  readonly requestId: string;
  readonly cancel: () => void;
}

interface HistoryWaiter {
  readonly request: AgentHistoryWaitRequest;
  readonly finish: (watermark: number | null) => void;
}

export interface PreviewAgentGatewaysOptions {
  /** Delay in milliseconds between streamed mock reply chunks. Defaults to 30ms. */
  readonly replyDelayMs?: number;
}

export interface PreviewAgentGatewaysHandle {
  readonly gateways: Partial<AppGateways>;
  dispose(): void;
}

const DEFAULT_MODEL: AgentModelIdentity = {
  providerId: "deepseek",
  modelId: "deepseek-v4-pro",
  revision: "preview-mock-1",
};

function normalizeId(value: string): string {
  return value.trim().toLowerCase();
}

function sameBinding(left: AgentConversationBinding | null, right: AgentConversationBinding | null | undefined): boolean {
  if (right === undefined) return true;
  if (left === null && right === null) return true;
  if (left === null || right === null) return false;
  return left.kind === right.kind && left.resourceId === right.resourceId;
}

function summarizeResource(resource: AgentContextResource): string {
  if ("path" in resource && resource.path) return `${resource.kind}:${resource.path}`;
  return `${resource.kind}:${resource.resourceId}`;
}

function buildMockReply(text: string, resources: readonly AgentContextResource[]): string {
  const trimmed = text.trim();
  const previewSnippet = trimmed.length > 120 ? `${trimmed.slice(0, 120)}…` : trimmed;
  const resourceLine = resources.length > 0
    ? `\n\n已接收附带上下文（${resources.length} 项）：${resources.map(summarizeResource).join("、")}。`
    : "";
  return `【预览模式模拟回复】已收到你的消息：「${previewSnippet || "（空内容）"}」。${resourceLine}\n\n当前运行在浏览器预览环境，此回复由 Core 预览 Mock Agent 生成，未调用外部模型服务。`;
}

function splitChunks(text: string, chunkCount = 3): string[] {
  const chars = Array.from(text);
  if (chars.length <= 24) return [text];
  const size = Math.max(1, Math.ceil(chars.length / chunkCount));
  const chunks: string[] = [];
  for (let index = 0; index < chars.length; index += size) {
    chunks.push(chars.slice(index, index + size).join(""));
  }
  return chunks;
}

function createPreviewAiAssistanceGateway(): AiAssistanceGateway {
  const { gateway } = createDemoAgentModelGateway();
  const unsupported = (): never => {
    throw new Error("预览模式下不会保存凭据或调用真实外部 AI 服务。");
  };
  return {
    getLlmConfiguration: () => gateway.getLlmConfiguration(),
    fetchLlmProviderModels: (providerId, refresh) => gateway.fetchLlmProviderModels(providerId, refresh),
    saveLlmProviderConfig: async () => gateway.getLlmConfiguration(),
    saveLlmModelRoutes: async () => gateway.getLlmConfiguration(),
    getChatGptAccountStatus: async () => ({ runtimeAvailable: false, configured: false, authType: "none" }),
    startChatGptLogin: async () => unsupported(),
    cancelChatGptLogin: async () => false,
    logoutChatGpt: async () => false,
    setCredential: async () => unsupported(),
    deleteCredential: async () => unsupported(),
    previewTask: async () => unsupported(),
    startRun: async () => unsupported(),
    getRun: async () => unsupported(),
    getLatestRun: async () => undefined,
    cancelRun: async () => false,
  };
}

/** Browser-preview mock Agent gateways owned by Core so PreviewWorkbench and
 * every plugin preview can create conversations, attach context, send messages,
 * and stream mock replies without requiring the desktop Electron host. */
export function createPreviewAgentGateways(options: PreviewAgentGatewaysOptions = {}): PreviewAgentGatewaysHandle {
  const replyDelayMs = Math.max(0, options.replyDelayMs ?? 30);
  const conversations = new Map<string, PreviewConversationRecord>();
  const deleted = new Set<string>();
  const prepared = new Map<string, PreparedEntry>();
  const startedTurns = new Map<string, { readonly turnId: string; readonly runId: string; outcome: "completed" | "failed" | "canceled" | "interrupted" | null }>();
  const activeTurns = new Map<string, ActiveTurn>();
  const waiters = new Set<HistoryWaiter>();
  const activityListeners = new Set<() => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const renames = new MockRenameReceipts();
  const archives = new MockArchiveReceipts(() => renames.epochId());
  const creations = new MockCreateBoundReceipts(() => renames.epochId());
  const deletions = new MockDeletionReceipts(() => renames.epochId());
  const commandGateway = new MockAgentCommandGateway(150);
  let disposed = false;

  function notifyActivity(): void {
    for (const listener of [...activityListeners]) {
      try { listener(); } catch { /* Listener errors do not disrupt preview state. */ }
    }
  }

  function ensureConversation(rawId: string, binding: AgentConversationBinding | null = null, title = "新对话"): PreviewConversationRecord {
    const id = normalizeId(rawId);
    if (deleted.has(id)) throw "notFound";
    const existing = conversations.get(id);
    if (existing) return existing;
    const now = new Date().toISOString();
    const record: PreviewConversationRecord = {
      id,
      title,
      archived: false,
      binding,
      createdAt: now,
      updatedAt: now,
      contextRevision: 1,
      contextState: EMPTY_AGENT_CONTEXT,
      events: [],
    };
    conversations.set(id, record);
    return record;
  }

  function summaryOf(record: PreviewConversationRecord): AgentConversationSummary {
    return {
      id: record.id,
      title: record.title,
      archived: record.archived,
      durableCount: record.events.length,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  function appendEvents(conversationId: string, requestId: string, payloads: readonly AgentEventPayload[]): void {
    if (disposed) return;
    const record = ensureConversation(conversationId);
    const timestampMs = Date.now();
    const baseSeq = record.events.length;
    const batch = payloads.map((payload, index) => decodeAgentEvent({
      schemaVersion: 1,
      conversationId: record.id,
      seq: baseSeq + index + 1,
      timestampMs,
      requestId,
      payload,
    }));
    const nextEvents = [...record.events, ...batch];
    applyAgentEvents(createAgentConversationProjection(record.id), nextEvents);
    record.events = nextEvents;
    record.updatedAt = new Date(timestampMs).toISOString();
    const watermark = record.events.length;
    for (const waiter of [...waiters]) {
      if (waiter.request.conversationId === record.id && watermark > waiter.request.afterSeq) {
        waiter.finish(watermark);
      }
    }
  }

  function waitForHistory(request: AgentHistoryWaitRequest, signal?: AbortSignal): Promise<AgentHistoryWaitResponse> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const id = normalizeId(request.conversationId);
    if (deleted.has(id)) return Promise.reject("notFound");
    const watermark = conversations.get(id)?.events.length ?? 0;
    if (disposed) return Promise.reject(new Error("预览模拟历史存储已关闭"));
    if (watermark > request.afterSeq) {
      return Promise.resolve(decodeAgentHistoryWaitResponse({
        schemaVersion: 1,
        conversationId: id,
        afterSeq: request.afterSeq,
        watermark,
      }));
    }
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer);
        timers.delete(timer);
        waiters.delete(waiter);
        signal?.removeEventListener("abort", abort);
      };
      const abort = (): void => {
        cleanup();
        reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      };
      const waiter: HistoryWaiter = {
        request: { ...request, conversationId: id },
        finish: (next) => {
          cleanup();
          resolve(decodeAgentHistoryWaitResponse({
            schemaVersion: 1,
            conversationId: id,
            afterSeq: request.afterSeq,
            watermark: next,
          }));
        },
      };
      const timer = setTimeout(() => waiter.finish(null), Math.min(Math.max(0, request.waitMs), 30_000));
      timers.add(timer);
      waiters.add(waiter);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  const sessionGateway: AgentSessionGateway = {
    create: async (conversationId) => {
      const record = ensureConversation(conversationId);
      return decodeAgentSessionResponse({
        schemaVersion: 1,
        conversationId: record.id,
        watermark: record.events.length,
      });
    },
    open: async (conversationId) => {
      const record = ensureConversation(conversationId);
      return decodeAgentSessionResponse({
        schemaVersion: 1,
        conversationId: record.id,
        watermark: record.events.length,
      });
    },
    readHistory: async (request) => {
      const id = normalizeId(request.conversationId);
      if (deleted.has(id)) throw "notFound";
      const all = conversations.get(id)?.events ?? [];
      const events = all.slice(request.afterSeq, request.afterSeq + request.limit);
      return structuredClone(decodeAgentHistoryResponse({
        schemaVersion: 1,
        conversationId: id,
        afterSeq: request.afterSeq,
        watermark: all.length,
        events,
        nextAfterSeq: request.afterSeq + events.length < all.length ? request.afterSeq + events.length : null,
      }));
    },
    waitForHistory,
  };

  function interruptTurn(conversationId: string, turnId: string): boolean {
    const id = normalizeId(conversationId);
    const active = activeTurns.get(id);
    if (!active || active.turnId !== turnId) return false;
    active.cancel();
    return true;
  }

  const taskObservationGateway: AppGateways["agentTaskObservationGateway"] = {
    observe: async (request) => {
      const id = normalizeId(request.conversationId);
      const active = activeTurns.get(id);
      const running = active !== undefined && active.turnId === request.turnId;
      if (running) {
        return decodeAgentTaskObservationResponse({
          schemaVersion: 1,
          conversationId: id,
          turnId: request.turnId,
          runId: request.runId,
          status: { type: "pending" },
        });
      }
      const matched = [...startedTurns.values()].find((entry) => entry.turnId === request.turnId && entry.runId === request.runId);
      const completion = matched?.outcome === "canceled" || matched?.outcome === "interrupted"
        ? "canceled"
        : matched?.outcome === "failed"
          ? "failed"
          : "completed";
      return decodeAgentTaskObservationResponse({
        schemaVersion: 1,
        conversationId: id,
        turnId: request.turnId,
        runId: request.runId,
        status: { type: "finished", completion, diagnostic: null },
      });
    },
  };

  const contextGateway: AgentContextGateway = {
    steeringOwner: {},
    directories: {
      read: async () => null,
      set: async () => null,
    },
    subscribeConfiguration: async () => () => {},
    readConfiguration: async (conversationId): Promise<AgentContextConfiguration | null> => {
      const record = conversations.get(normalizeId(conversationId));
      if (!record) return null;
      return { revision: record.contextRevision, state: record.contextState };
    },
    saveConfiguration: async (conversationId, expectedRevision, state): Promise<AgentContextConfiguration> => {
      const record = ensureConversation(conversationId);
      const decoded = decodeAgentContextState(state);
      record.contextRevision = Math.max(record.contextRevision, expectedRevision) + 1;
      record.contextState = decoded;
      return { revision: record.contextRevision, state: decoded };
    },
    taskObservation: taskObservationGateway,
    recoverQueue: async () => null,
    sessions: sessionGateway,
    list: async (): Promise<readonly AgentContextConversation[]> =>
      [...conversations.values()]
        .filter((item) => !item.archived && item.binding === null)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .map((item) => ({ conversationId: item.id, title: item.title })),
    search: async (): Promise<readonly AgentContextSelection[]> => [],
    catalog: async (): Promise<readonly AgentContextSelection[]> => [],
    recommend: async (candidate: AgentContextSelection): Promise<AgentContextSelection> => candidate,
    prepare: async (request: AgentContextPrepareRequest): Promise<AgentContextPreview> => {
      const conversationId = normalizeId(request.conversationId);
      const requestId = normalizeId(request.requestId);
      ensureConversation(conversationId);
      const key = `${conversationId}:${requestId}`;
      const existing = prepared.get(key);
      if (existing) return existing.preview;
      const model: AgentModelIdentity = request.model
        ? { providerId: request.model.providerId, modelId: request.model.modelId, revision: "preview-mock-1" }
        : DEFAULT_MODEL;
      const preview = decodeAgentContextPreview({
        schemaVersion: 1,
        conversationId,
        requestId,
        turnId: crypto.randomUUID(),
        contextSnapshotId: crypto.randomUUID(),
        input: {
          text: request.text,
          ...(request.userInput && request.userInput.length > 0 ? { userInput: request.userInput } : {}),
          model,
          reasoningEffort: request.model?.reasoningEffort ?? null,
          context: [],
        },
        ...(request.queue ? { queue: request.queue } : {}),
      });
      prepared.set(key, { preview, resources: request.resources });
      return preview;
    },
    restore: async (receipt: AgentContextReceipt): Promise<AgentContextPreview> => {
      const key = `${normalizeId(receipt.conversationId)}:${normalizeId(receipt.requestId)}`;
      const entry = prepared.get(key);
      if (!entry) throw "notFound";
      return entry.preview;
    },
    start: async (preview: AgentContextPreview) => {
      const conversationId = normalizeId(preview.conversationId);
      const requestId = normalizeId(preview.requestId);
      const key = `${conversationId}:${requestId}`;
      const prior = startedTurns.get(key);
      if (prior) {
        return decodeAgentStartResponse({
          schemaVersion: 1,
          conversationId,
          requestId,
          turnId: prior.turnId,
          runId: prior.runId,
          alreadyStarted: true,
          outcome: prior.outcome,
        });
      }
      ensureConversation(conversationId);
      const entry = prepared.get(key);
      const runId = crypto.randomUUID();
      const startedRecord = { turnId: preview.turnId, runId, outcome: null as "completed" | "failed" | "canceled" | "interrupted" | null };
      startedTurns.set(key, startedRecord);

      const userItemId = crypto.randomUUID();
      appendEvents(conversationId, requestId, [
        { type: "turnStarted", turnId: preview.turnId, contextSnapshotId: preview.contextSnapshotId, model: preview.input.model },
        { type: "itemStarted", turnId: preview.turnId, itemId: userItemId, kind: { type: "userMessage" } },
        { type: "textDelta", turnId: preview.turnId, itemId: userItemId, text: preview.input.text },
        { type: "itemCompleted", turnId: preview.turnId, itemId: userItemId },
        { type: "phaseChanged", turnId: preview.turnId, phase: "runningModel" },
      ]);

      const assistantItemId = crypto.randomUUID();
      const chunks = splitChunks(buildMockReply(preview.input.text, entry?.resources ?? []));
      let step = 0;
      let stopped = false;
      let pendingTimer: ReturnType<typeof setTimeout> | undefined;

      const finishTurn = (outcome: "completed" | "canceled") => {
        if (stopped) return;
        stopped = true;
        if (pendingTimer !== undefined) {
          clearTimeout(pendingTimer);
          timers.delete(pendingTimer);
          pendingTimer = undefined;
        }
        activeTurns.delete(conversationId);
        startedRecord.outcome = outcome;
        appendEvents(conversationId, requestId, [{ type: "turnFinished", turnId: preview.turnId, outcome }]);
        notifyActivity();
      };

      activeTurns.set(conversationId, {
        conversationId,
        turnId: preview.turnId,
        requestId,
        cancel: () => finishTurn("canceled"),
      });
      notifyActivity();

      const pump = () => {
        if (stopped || disposed) return;
        if (step === 0) {
          appendEvents(conversationId, requestId, [
            { type: "itemStarted", turnId: preview.turnId, itemId: assistantItemId, kind: { type: "assistantMessage" } },
            { type: "textDelta", turnId: preview.turnId, itemId: assistantItemId, text: chunks[0]! },
          ]);
        } else if (step < chunks.length) {
          appendEvents(conversationId, requestId, [
            { type: "textDelta", turnId: preview.turnId, itemId: assistantItemId, text: chunks[step]! },
          ]);
        } else {
          appendEvents(conversationId, requestId, [
            { type: "itemCompleted", turnId: preview.turnId, itemId: assistantItemId },
          ]);
          finishTurn("completed");
          return;
        }
        step += 1;
        pendingTimer = setTimeout(pump, replyDelayMs);
        timers.add(pendingTimer);
      };

      pendingTimer = setTimeout(pump, replyDelayMs);
      timers.add(pendingTimer);

      return decodeAgentStartResponse({
        schemaVersion: 1,
        conversationId,
        requestId,
        turnId: preview.turnId,
        runId,
        alreadyStarted: false,
        outcome: null,
      });
    },
    interrupt: async (conversationId, turnId) => {
      interruptTurn(conversationId, turnId);
    },
  };

  const gateways: Partial<AppGateways> = {
    agentSessionGateway: sessionGateway,
    agentContextGateway: contextGateway,
    agentTurnGateway: {
      interrupt: async (request) => decodeAgentInterruptResponse({
        schemaVersion: 1,
        conversationId: normalizeId(request.conversationId),
        turnId: request.turnId,
        cancellationRequested: interruptTurn(request.conversationId, request.turnId),
      }),
    },
    agentTaskObservationGateway: taskObservationGateway,
    agentMetadataGateway: {
      read: async (request) => summaryOf(ensureConversation(request.id, request.binding ?? null)),
    },
    agentCatalogGateway: {
      list: async (request) => {
        const rows = [...conversations.values()]
          .filter((item) => item.archived === request.archived && sameBinding(item.binding, request.binding))
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
          .slice(0, Math.max(1, request.limit))
          .map(summaryOf);
        return decodeAgentCatalogPage({ schemaVersion: 1, conversations: rows, next: null });
      },
      rename: async (request) => renames.apply(request, (validated) => {
        const record = ensureConversation(validated.id);
        record.title = validated.title;
        record.updatedAt = new Date().toISOString();
      }),
      renameStatus: async (request) => renames.status(request),
      activity: async (request): Promise<readonly AgentConversationActivity[]> =>
        [...activeTurns.values()]
          .filter((active) => {
            const record = conversations.get(active.conversationId);
            return record ? sameBinding(record.binding, request.binding) : false;
          })
          .map((active) => ({ id: active.conversationId, internal: false })),
      subscribeActivity: async (changed) => {
        activityListeners.add(changed);
        return () => { activityListeners.delete(changed); };
      },
    },
    agentCreationGateway: {
      createBound: async (request) => creations.apply(
        request,
        () => undefined,
        (validated) => { ensureConversation(validated.id, validated.binding); },
      ),
      createBoundStatus: async (request) => creations.status(request),
    },
    agentArchiveGateway: {
      setArchived: async (request) => archives.apply(request, (validated) => {
        const record = ensureConversation(validated.id);
        record.archived = validated.archived;
        record.updatedAt = new Date().toISOString();
      }),
      archiveStatus: async (request) => archives.status(request),
    },
    agentDeletionGateway: {
      delete: async (request, writeOptions) => {
        const validated = deletions.validateWrite(request, writeOptions);
        deletions.apply(validated, () => {
          const id = normalizeId(validated.conversationId);
          activeTurns.get(id)?.cancel();
          conversations.delete(id);
          deleted.add(id);
        });
        return decodeAgentDeletionResponse({
          schemaVersion: 1,
          requestId: validated.requestId,
          conversationId: validated.conversationId,
        });
      },
      status: async (request) => deletions.status(request),
    },
    agentDeletionBatchGateway: {
      deleteBatch: async (requests) => decodeAgentDeletionBatchResponse({
        schemaVersion: 1,
        results: requests.map((request) => {
          const id = normalizeId(request.conversationId);
          activeTurns.get(id)?.cancel();
          conversations.delete(id);
          deleted.add(id);
          return {
            requestId: request.requestId,
            conversationId: request.conversationId,
            outcome: { status: "deleted" as const },
          };
        }),
      }),
    },
    agentSearchGateway: {
      search: async (request) => {
        const term = request.term.trim().toLowerCase();
        const hits = [...conversations.values()]
          .filter((item) => item.archived === request.scope.archived && sameBinding(item.binding, request.scope.binding))
          .filter((item) => !term || item.title.toLowerCase().includes(term))
          .slice(0, Math.max(1, request.scope.limit))
          .map((item) => ({
            conversation: summaryOf(item),
            excerpt: item.title,
            itemId: null,
            turnId: null,
            startSeq: null,
            completed: true,
          }));
        return decodeAgentSearchPage({ schemaVersion: 1, hits, next: null });
      },
    },
    agentConversationExportGateway: {
      snapshot: async (conversationId) => {
        const record = ensureConversation(conversationId);
        return decodeAgentConversationExport({
          format: "research-assistant.conversation",
          schemaVersion: 1,
          conversation: {
            id: record.id,
            title: record.title,
            archived: record.archived,
            createdAt: record.createdAt,
            updatedAt: record.updatedAt,
          },
          watermark: record.events.length,
          turns: [],
        });
      },
      download: async (conversationId) => {
        const record = ensureConversation(conversationId);
        return decodeAgentConversationDownload({
          schemaVersion: 1,
          conversationId: record.id,
          watermark: record.events.length,
          destinationPath: `preview://${record.id}.json`,
          byteSize: 0,
        });
      },
    },
    agentSubtaskGateway: {
      list: async () => [],
      subscribe: async () => () => {},
      reconcile: async () => { throw "notFound"; },
      resumeWorkspace: async () => undefined,
      resumeNote: async () => undefined,
      resumeReadingNote: async () => undefined,
    },
    agentSkillCatalogGateway: {
      list: async () => decodeAgentSkillCatalog({
        schemaVersion: 1,
        environmentId: "application",
        skills: [],
        errors: [],
      }),
      setEnabled: async () => decodeAgentSkillCatalog({
        schemaVersion: 1,
        environmentId: "application",
        skills: [],
        errors: [],
      }),
    },
    agentMcpGateway: {
      list: async () => [],
      install: async () => undefined,
      revoke: async () => undefined,
    },
    agentCommandGateway: commandGateway,
    getAiAssistanceGateway: createPreviewAiAssistanceGateway(),
  };

  return {
    gateways,
    dispose(): void {
      disposed = true;
      for (const timer of [...timers]) clearTimeout(timer);
      timers.clear();
      for (const active of [...activeTurns.values()]) active.cancel();
      activeTurns.clear();
      for (const waiter of [...waiters]) waiter.finish(null);
      waiters.clear();
      activityListeners.clear();
      commandGateway.dispose();
    },
  };
}
