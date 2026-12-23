// Original exact pending one-shot approvals: cancellation/timeout closes the receiver and stale UI cannot write.
import {randomUUID} from 'node:crypto';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {AgentCancellation} from '../agent/cancellation.mts';
import type {Document} from './storage.mts';

export interface Request {
  id: string;
  conversationId: string;
  rootConversationId: string;
  sourceSubagentTitle: string | null;
  createdAtMs: number;
  documentId: string;
  name: string;
  path: string;
  before: string;
  after: string;
}

export interface ApprovalOrigin {
  readonly rootConversationId?: string;
  readonly sourceSubagentTitle?: string | null;
  readonly createdAtMs?: number;
}

export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    id: {shape: {kind: 'string'}},
    conversationId: {shape: {kind: 'string'}},
    rootConversationId: {shape: {kind: 'string'}},
    sourceSubagentTitle: {shape: {kind: 'option', item: {kind: 'string'}}, default: null},
    createdAtMs: {shape: {kind: 'f64'}, default: 0},
    documentId: {shape: {kind: 'string'}},
    name: {shape: {kind: 'string'}},
    path: {shape: {kind: 'string'}},
    before: {shape: {kind: 'string'}},
    after: {shape: {kind: 'string'}},
  },
});

interface Pending {
  request: Request;
  closed: boolean;
  resolve(allow: boolean): void;
}

export class Approvals {
  private readonly requests = new Map<string, Pending>();
  constructor(
    private readonly onChanged?: (conversationId: string, rootConversationId: string) => void,
  ) {}

  private notify(conversationId: string, rootConversationId: string): void {
    try {
      this.onChanged?.(conversationId, rootConversationId);
    } catch {
      /* Notification delivery failure must never break approval state transitions. */
    }
  }

  private belongsToScope(request: Request, conversation: string): boolean {
    return request.conversationId === conversation || request.rootConversationId === conversation;
  }

  pending(conversation: string): Request[] {
    for (const [id, value] of this.requests) {
      if (value.closed) this.requests.delete(id);
    }
    return [...this.requests.values()]
      .filter(value => this.belongsToScope(value.request, conversation))
      .map(value => ({...value.request}))
      .sort((left, right) => left.createdAtMs - right.createdAtMs);
  }

  decide(conversation: string, id: string, allow: boolean): void {
    const value = this.requests.get(id);
    if (!value) throw new Error('写入请求已结束');
    if (!this.belongsToScope(value.request, conversation)) throw new Error('写入请求不属于当前对话');
    this.requests.delete(id);
    if (value.closed) throw new Error('写入请求已取消');
    value.resolve(allow);
    value.closed = true;
    this.notify(value.request.conversationId, value.request.rootConversationId);
  }

  async ask(
    conversation: string,
    document: Document,
    after: string,
    cancellation: AgentCancellation,
    origin?: ApprovalOrigin,
  ): Promise<void> {
    if (cancellation.isCancelled()) throw new Error('本次内置文档写入已取消');
    const id = randomUUID();
    let receive!: (allow: boolean) => void;
    const decision = new Promise<boolean>(resolve => {receive = resolve;});
    for (const [key, value] of this.requests) {
      if (value.closed) this.requests.delete(key);
    }
    if (this.requests.size >= 16) throw new Error('等待授权的写入过多，请先处理现有请求');
    const value: Pending = {
      request: {
        id,
        conversationId: conversation,
        rootConversationId: origin?.rootConversationId ?? conversation,
        sourceSubagentTitle: origin?.sourceSubagentTitle ?? null,
        createdAtMs: origin?.createdAtMs ?? Date.now(),
        documentId: document.id,
        name: document.name,
        path: document.path,
        before: document.content,
        after,
      },
      closed: false,
      resolve: receive,
    };
    this.requests.set(id, value);
    this.notify(value.request.conversationId, value.request.rootConversationId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<null>(resolve => {timer = setTimeout(() => resolve(null), 1800 * 1000);});
      const result = await Promise.race([cancellation.cancelled().then(() => null), decision, timeout]);
      if (cancellation.isCancelled() || result === null) throw new Error('用户未授权本次内置文档写入；原内容保持不变');
      if (!result) {
        throw new Error(
          new TextDecoder().decode(
            encodeCanonicalJsonValue({
              code: 'edit_declined',
              message: '用户拒绝本次内置文档写入；原内容保持不变',
              operationId: id,
              conversationId: conversation,
            }),
          ),
        );
      }
    } finally {
      if (timer) clearTimeout(timer);
      const stillQueued = this.requests.delete(id);
      value.closed = true;
      if (stillQueued) {
        this.notify(value.request.conversationId, value.request.rootConversationId);
      }
    }
  }
}
