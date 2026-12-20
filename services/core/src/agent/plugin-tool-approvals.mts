import { randomUUID } from 'node:crypto';
import { checkModelSignal } from '@research-assistant/agent-core/model';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { Connection } from '../storage/connection.mts';
import type { AppStore } from '../storage/index.mts';
import { getSubagentBinding } from './subagents/repository.mts';
import * as subtasks from './repository/subtasks.mts';

export type PluginToolApprovalDecision = 'allow_once' | 'allow_session' | 'allow_subagent_session' | 'deny';

export interface PluginToolApprovalRequest {
  readonly id: string;
  readonly conversationId: string;
  readonly rootConversationId: string;
  readonly sourceSubagentTitle: string | null;
  readonly createdAtMs: number;
  readonly callId: string;
  readonly pluginId: string;
  readonly toolName: string;
  readonly displayToolName: string;
  readonly description: string;
  readonly argumentsJson: string;
  readonly riskLevel: 'safe' | 'risky';
}

export type PluginToolApprovalAskInput = Omit<
  PluginToolApprovalRequest,
  'id' | 'rootConversationId' | 'sourceSubagentTitle' | 'createdAtMs'
> & {
  readonly rootConversationId?: string;
  readonly sourceSubagentTitle?: string | null;
  readonly createdAtMs?: number;
};

export const PluginToolApprovalDecisionSerde = defineSerde<PluginToolApprovalDecision>({
  kind: 'enum',
  variants: [
    { name: 'allow_once', unit: true, shape: { kind: 'unit' } },
    { name: 'allow_session', unit: true, shape: { kind: 'unit' } },
    { name: 'allow_subagent_session', unit: true, shape: { kind: 'unit' } },
    { name: 'deny', unit: true, shape: { kind: 'unit' } },
  ],
});

export const PluginToolApprovalRequestSerde = defineSerde<PluginToolApprovalRequest>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    id: { shape: { kind: 'string' } },
    conversationId: { shape: { kind: 'string' } },
    rootConversationId: { shape: { kind: 'string' } },
    sourceSubagentTitle: { shape: { kind: 'option', item: { kind: 'string' } }, default: null },
    createdAtMs: { shape: { kind: 'f64' }, default: 0 },
    callId: { shape: { kind: 'string' } },
    pluginId: { shape: { kind: 'string' } },
    toolName: { shape: { kind: 'string' } },
    displayToolName: { shape: { kind: 'string' } },
    description: { shape: { kind: 'string' } },
    argumentsJson: { shape: { kind: 'string' } },
    riskLevel: {
      shape: {
        kind: 'enum',
        variants: [
          { name: 'safe', unit: true, shape: { kind: 'unit' } },
          { name: 'risky', unit: true, shape: { kind: 'unit' } },
        ],
      },
    },
  },
});

interface PendingToolApproval {
  readonly request: PluginToolApprovalRequest;
  closed: boolean;
  resolve(decision: PluginToolApprovalDecision): void;
}

const MAX_PENDING_APPROVALS = 16;
const APPROVAL_TIMEOUT_MS = 30 * 60 * 1000;

async function grantsTableExists(db: Connection): Promise<boolean> {
  const row = await db.get<{ readonly present: number | bigint }>(
    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_plugin_tool_grants') AS present",
  );
  return row !== undefined && (row.present === 1 || row.present === 1n);
}

async function resolveAncestorConversationIds(db: Connection, conversationId: string): Promise<string[]> {
  const ids: string[] = [conversationId];
  const seen = new Set<string>(ids);
  let cursor = conversationId;
  for (let hop = 0; hop < 8; hop++) {
    let parentId: string | null = null;
    try {
      const binding = await getSubagentBinding(db, cursor);
      if (binding !== null) {
        parentId = binding.parentConversationId;
      }
    } catch { }
    if (parentId === null) {
      try {
        const subtask = await subtasks.findByChild(db, cursor);
        if (subtask !== null) {
          parentId = subtask.parent_conversation_id;
        }
      } catch { }
    }
    if (parentId === null || seen.has(parentId)) {
      break;
    }
    seen.add(parentId);
    ids.push(parentId);
    cursor = parentId;
  }
  return ids;
}

export async function isPluginToolGranted(
  store: AppStore,
  conversationId: string,
  qualifiedToolName: string,
): Promise<boolean> {
  const guard = await store.connection();
  try {
    if (!(await grantsTableExists(guard.raw))) {
      return false;
    }
    const candidateIds = await resolveAncestorConversationIds(guard.raw, conversationId);
    for (const candidateId of candidateIds) {
      const row = await guard.raw.get<{ readonly present: number | bigint }>(
        'SELECT 1 AS present FROM agent_plugin_tool_grants WHERE conversation_id = ?1 AND tool_name = ?2',
        [candidateId, qualifiedToolName],
      );
      if (row !== undefined && (row.present === 1 || row.present === 1n)) {
        return true;
      }
    }
    return false;
  } finally {
    await guard.close();
  }
}

export async function grantPluginToolForSession(
  store: AppStore,
  conversationId: string,
  qualifiedToolName: string,
): Promise<void> {
  const guard = await store.connection();
  try {
    if (!(await grantsTableExists(guard.raw))) {
      return;
    }
    await guard.raw.run(
      `INSERT INTO agent_plugin_tool_grants (conversation_id, tool_name, granted_at)
       VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(conversation_id, tool_name) DO UPDATE SET granted_at = excluded.granted_at`,
      [conversationId, qualifiedToolName],
    );
  } finally {
    await guard.close();
  }
}

export class PluginToolApprovals {
  private readonly requests = new Map<string, PendingToolApproval>();

  private belongsToScope(request: PluginToolApprovalRequest, conversationId: string): boolean {
    return request.conversationId === conversationId || request.rootConversationId === conversationId;
  }

  pending(conversationId: string): PluginToolApprovalRequest[] {
    for (const [id, entry] of this.requests) {
      if (entry.closed) this.requests.delete(id);
    }
    return [...this.requests.values()]
      .filter(entry => this.belongsToScope(entry.request, conversationId))
      .map(entry => ({ ...entry.request }))
      .sort((left, right) => left.createdAtMs - right.createdAtMs);
  }

  inspect(conversationId: string, requestId: string): PluginToolApprovalRequest {
    const entry = this.requests.get(requestId);
    if (entry === undefined || entry.closed) {
      throw '插件工具审批请求已结束';
    }
    if (!this.belongsToScope(entry.request, conversationId)) {
      throw '插件工具审批请求不属于当前对话';
    }
    return entry.request;
  }

  decide(conversationId: string, requestId: string, decision: PluginToolApprovalDecision): void {
    const entry = this.requests.get(requestId);
    if (entry === undefined) {
      throw '插件工具审批请求已结束';
    }
    if (!this.belongsToScope(entry.request, conversationId)) {
      throw '插件工具审批请求不属于当前对话';
    }
    this.requests.delete(requestId);
    if (entry.closed) {
      throw '插件工具审批请求已取消';
    }
    entry.closed = true;
    entry.resolve(decision);
  }

  resolveMatchingSiblings(
    rootConversationId: string,
    toolName: string,
    decision: PluginToolApprovalDecision,
  ): string[] {
    const affectedConversations = new Set<string>();
    for (const [id, entry] of [...this.requests.entries()]) {
      if (entry.closed) {
        this.requests.delete(id);
        continue;
      }
      if (entry.request.rootConversationId === rootConversationId && entry.request.toolName === toolName) {
        this.requests.delete(id);
        entry.closed = true;
        affectedConversations.add(entry.request.conversationId);
        entry.resolve(decision);
      }
    }
    return [...affectedConversations];
  }

  async ask(
    input: PluginToolApprovalAskInput,
    options: {
      readonly signal?: AbortSignal;
      readonly timeoutMs?: number;
      readonly onChanged?: (conversationId: string) => void;
    } = {},
  ): Promise<PluginToolApprovalDecision | 'timeout'> {
    checkModelSignal(options.signal);
    for (const [id, entry] of this.requests) {
      if (entry.closed) this.requests.delete(id);
    }
    if (this.requests.size >= MAX_PENDING_APPROVALS) {
      throw new Error('等待审批的插件工具调用过多，请先处理当前审批请求');
    }
    const id = randomUUID();
    const rootConversationId = input.rootConversationId ?? input.conversationId;
    const sourceSubagentTitle = input.sourceSubagentTitle ?? null;
    const createdAtMs = input.createdAtMs ?? Date.now();
    const notifyChanged = () => {
      options.onChanged?.(input.conversationId);
      if (rootConversationId !== input.conversationId) {
        options.onChanged?.(rootConversationId);
      }
    };
    let receive!: (decision: PluginToolApprovalDecision) => void;
    const decisionPromise = new Promise<PluginToolApprovalDecision>(resolve => {
      receive = resolve;
    });
    const entry: PendingToolApproval = {
      request: {
        ...input,
        id,
        rootConversationId,
        sourceSubagentTitle,
        createdAtMs,
      },
      closed: false,
      resolve: receive,
    };
    this.requests.set(id, entry);
    notifyChanged();

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const timeoutPromise = new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => resolve('timeout'), options.timeoutMs ?? APPROVAL_TIMEOUT_MS);
      });
      const races: Promise<PluginToolApprovalDecision | 'timeout' | 'aborted'>[] = [
        decisionPromise,
        timeoutPromise,
      ];
      if (options.signal !== undefined) {
        const abortPromise = new Promise<'aborted'>(resolve => {
          if (options.signal!.aborted) {
            resolve('aborted');
            return;
          }
          onAbort = () => resolve('aborted');
          options.signal!.addEventListener('abort', onAbort, { once: true });
        });
        races.push(abortPromise);
      }
      const outcome = await Promise.race(races);
      if (outcome === 'aborted') {
        checkModelSignal(options.signal);
      }
      return outcome === 'aborted' ? 'timeout' : outcome;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort !== undefined && options.signal !== undefined) {
        options.signal.removeEventListener('abort', onAbort);
      }
      const wasOpen = !entry.closed;
      entry.closed = true;
      const removed = this.requests.delete(id);
      if (wasOpen || removed) {
        notifyChanged();
      }
    }
  }
}

export function agentPluginToolsPending(
  store: AppStore,
  conversationId: string,
): PluginToolApprovalRequest[] {
  return store.pluginToolApprovals().pending(conversationId);
}

export async function agentPluginToolsDecide(
  store: AppStore,
  conversationId: string,
  requestId: string,
  decision: PluginToolApprovalDecision,
): Promise<void> {
  const approvals = store.pluginToolApprovals();
  const pending = approvals.inspect(conversationId, requestId);
  if (decision === 'allow_session') {
    try {
      await grantPluginToolForSession(store, pending.rootConversationId, pending.toolName);
    } catch {
      throw '保存插件工具会话授权失败';
    }
  } else if (decision === 'allow_subagent_session') {
    try {
      await grantPluginToolForSession(store, pending.conversationId, pending.toolName);
    } catch {
      throw '保存插件工具会话授权失败';
    }
  }
  approvals.decide(conversationId, requestId, decision);
  const affected = new Set<string>([conversationId, pending.conversationId, pending.rootConversationId]);
  if (decision === 'allow_session') {
    for (const siblingConvId of approvals.resolveMatchingSiblings(pending.rootConversationId, pending.toolName, 'allow_session')) {
      affected.add(siblingConvId);
    }
  }
  for (const targetId of affected) {
    store.notifyAgentPluginToolsApprovalChanged(targetId);
  }
}
