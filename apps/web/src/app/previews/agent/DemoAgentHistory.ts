import {
  applyAgentEvents, createAgentConversationProjection, decodeAgentEvent, decodeAgentHistoryResponse, decodeAgentHistoryWaitResponse, decodeAgentSessionResponse,
  type AgentEvent, type AgentEventPayload, type AgentHistoryWaitRequest, type AgentHistoryWaitResponse,
  type AgentModelIdentity,
} from "@research-assistant/core/agent";
import type { AgentSessionGateway } from "@research-assistant/data/agent";

export interface DemoSubmissionAdmission {
  readonly scope: { readonly conversationId: string; readonly requestId: string; readonly contextSnapshotId: string };
  readonly turnId: string;
}

interface Waiter {
  readonly request: AgentHistoryWaitRequest;
  readonly finish: (watermark: number | null) => void;
}

/** Minimal neutral simulated durable event I/O for independent Agent tests. */
export class DemoAgentHistory {
  snapshot() { return structuredClone({ events: this.events, admissions: this.admissions, finished: this.finished, deleted: this.deleted }); }
  onChange: (() => void) | undefined;
  private readonly events = new Map<string, readonly AgentEvent[]>();
  private readonly admissions = new Map<string, DemoSubmissionAdmission>();
  private readonly finished = new Set<string>();
  private readonly deleted = new Set<string>();
  private readonly waiters = new Set<Waiter>();
  private disposed = false;

  private turnKey(value: DemoSubmissionAdmission): string { return JSON.stringify([value.scope.conversationId, value.turnId]); }
  private watermark(id: string): number { return this.events.get(id)?.length ?? 0; }
  assertAvailable(id: string): void { if (this.deleted.has(id)) throw "notFound"; }

  private append(value: DemoSubmissionAdmission, payloads: readonly AgentEventPayload[]): void {
    if (this.disposed) throw new Error("模拟历史存储已关闭");
    const conversationId = value.scope.conversationId;
    this.assertAvailable(conversationId);
    const previous = this.events.get(conversationId) ?? [];
    const timestampMs = Date.now();
    const batch = payloads.map((payload, index) => decodeAgentEvent({ schemaVersion: 1, conversationId,
      seq: previous.length + index + 1, timestampMs, requestId: value.scope.requestId, payload }));
    applyAgentEvents(createAgentConversationProjection(conversationId), [...previous, ...batch]);
    this.events.set(conversationId, [...previous, ...batch]);
    this.onChange?.();
    for (const waiter of [...this.waiters]) {
      if (waiter.request.conversationId === conversationId && this.watermark(conversationId) > waiter.request.afterSeq) waiter.finish(this.watermark(conversationId));
    }
  }
  private textDeltas(turnId: string, itemId: string, text: string): AgentEventPayload[] {
    const chars = Array.from(text), output: AgentEventPayload[] = [];
    for (let start = 0; start < chars.length; start += 65_536) output.push({type: "textDelta", turnId, itemId, text: chars.slice(start, start + 65_536).join("")});
    return output;
  }
  private message(turnId: string, text: string, kind: "userMessage" | "assistantMessage"): AgentEventPayload[] {
    const itemId = crypto.randomUUID();
    return [{ type: "itemStarted", turnId, itemId, kind: { type: kind } },
      ...this.textDeltas(turnId, itemId, text), { type: "itemCompleted", turnId, itemId }];
  }
  start(value: DemoSubmissionAdmission, text: string, model: AgentModelIdentity = { providerId: "fixture", modelId: "demo-agent", revision: "1" }): void {
    const key = this.turnKey(value), existing = this.admissions.get(key);
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(value)) throw new Error("模拟历史轮次身份冲突");
      return;
    }
    this.append(value, [{ type: "turnStarted", turnId: value.turnId, contextSnapshotId: value.scope.contextSnapshotId, model },
      ...this.message(value.turnId, text, "userMessage"), {type:"phaseChanged",turnId:value.turnId,phase:"runningModel"}]);
    this.admissions.set(key, structuredClone(value));
  }
  steer(value: DemoSubmissionAdmission, itemId: string, text: string): void {
    if (this.finished.has(this.turnKey(value))) throw "closed";
    this.append(value, [{type: "itemStarted", turnId: value.turnId, itemId, kind: {type: "userMessage"}}, {type: "textDelta", turnId: value.turnId, itemId, text}, {type: "itemCompleted", turnId: value.turnId, itemId}]);
  }
  finish(value: DemoSubmissionAdmission, outcome: "failed" | "canceled"): void {
    const key = this.turnKey(value);
    if (this.disposed || this.finished.has(key)) return;
    this.append(value, [{ type: "turnFinished", turnId: value.turnId, outcome }]);
    this.finished.add(key);
  }
  private wait(request: AgentHistoryWaitRequest, signal?: AbortSignal): Promise<AgentHistoryWaitResponse> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    this.assertAvailable(request.conversationId);
    const watermark = this.watermark(request.conversationId);
    if (this.disposed) return Promise.reject(new Error("模拟历史存储已关闭"));
    if (watermark > request.afterSeq) return Promise.resolve(decodeAgentHistoryWaitResponse({ schemaVersion: 1,
      conversationId: request.conversationId, afterSeq: request.afterSeq, watermark }));
    if (!Number.isSafeInteger(request.waitMs) || request.waitMs < 0 || request.waitMs > 30_000) return Promise.reject(new Error("模拟历史等待范围无效"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => waiter.finish(null), request.waitMs);
      const cleanup = (): void => { clearTimeout(timer); this.waiters.delete(waiter); signal?.removeEventListener("abort", abort); };
      const abort = (): void => { cleanup(); reject(signal?.reason ?? new DOMException("Aborted", "AbortError")); };
      const waiter: Waiter = { request: { ...request }, finish: (next) => {
        cleanup();
        resolve(decodeAgentHistoryWaitResponse({ schemaVersion: 1, conversationId: request.conversationId, afterSeq: request.afterSeq, watermark: next }));
      } };
      this.waiters.add(waiter);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }
  readonly gateway: AgentSessionGateway = {
    create: async (conversationId) => { this.assertAvailable(conversationId); return decodeAgentSessionResponse({ schemaVersion: 1, conversationId, watermark: this.watermark(conversationId) }); },
    open: async (conversationId) => { this.assertAvailable(conversationId); return decodeAgentSessionResponse({ schemaVersion: 1, conversationId, watermark: this.watermark(conversationId) }); },
    readHistory: async (request) => {
      this.assertAvailable(request.conversationId);
      const all = this.events.get(request.conversationId) ?? [], events = all.slice(request.afterSeq, request.afterSeq + request.limit);
      return structuredClone(decodeAgentHistoryResponse({ schemaVersion: 1, conversationId: request.conversationId,
        afterSeq: request.afterSeq, watermark: all.length, events,
        nextAfterSeq: request.afterSeq + events.length < all.length ? request.afterSeq + events.length : null }));
    },
    waitForHistory: (request, signal) => this.wait(request, signal),
  };
  dispose(): void {
    this.disposed = true;
    for (const waiter of [...this.waiters]) waiter.finish(null);
  }
}
