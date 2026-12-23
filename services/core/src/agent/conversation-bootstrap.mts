import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../storage/connection.mts';
import type { AppStore } from '../storage/index.mts';
import {
  ConversationGoalHistoryRecordSerde,
  ConversationGoalPolicySerde,
  ConversationGoalRecordSerde,
  getConversationGoalIn,
  getConversationGoalPolicyIn,
  listConversationGoalHistoryIn,
  type ConversationGoalHistoryRecord,
  type ConversationGoalPolicy,
  type ConversationGoalRecord,
} from './goal-state.mts';
import {
  getWebAccessPolicyIn,
  WebAccessPolicySerde,
  type WebAccessPolicy,
} from './web-access-policy.mts';
import {
  ChildTaskSummarySerde,
  listIn as listSubtasksIn,
  type ChildTaskSummary,
} from './subtask-commands.mts';
import {
  PluginToolApprovalRequestSerde,
  type PluginToolApprovalRequest,
} from './plugin-tool-approvals.mts';
import {
  RequestSerde as SystemDocumentApprovalRequestSerde,
  type Request as SystemDocumentApprovalRequest,
} from '../system-documents/approvals.mts';

export interface ConversationBootstrap {
  readonly schemaVersion: number;
  readonly conversationId: string;
  readonly goalPolicy: ConversationGoalPolicy;
  readonly goal: ConversationGoalRecord | null;
  readonly goalHistory: readonly ConversationGoalHistoryRecord[];
  readonly webAccessPolicy: WebAccessPolicy;
  readonly subtasks: readonly ChildTaskSummary[];
  readonly pendingPluginToolApprovals: readonly PluginToolApprovalRequest[];
  readonly pendingSystemDocumentApprovals: readonly SystemDocumentApprovalRequest[];
}

export const ConversationBootstrapSerde = defineSerde<ConversationBootstrap>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u32' } },
    conversationId: { shape: { kind: 'uuid' } },
    goalPolicy: { shape: { kind: 'ref', resolve: () => ConversationGoalPolicySerde.shape } },
    goal: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => ConversationGoalRecordSerde.shape } } },
    goalHistory: { shape: { kind: 'array', item: { kind: 'ref', resolve: () => ConversationGoalHistoryRecordSerde.shape } } },
    webAccessPolicy: { shape: { kind: 'ref', resolve: () => WebAccessPolicySerde.shape } },
    subtasks: { shape: { kind: 'array', item: { kind: 'ref', resolve: () => ChildTaskSummarySerde.shape } } },
    pendingPluginToolApprovals: {
      shape: { kind: 'array', item: { kind: 'ref', resolve: () => PluginToolApprovalRequestSerde.shape } },
    },
    pendingSystemDocumentApprovals: {
      shape: { kind: 'array', item: { kind: 'ref', resolve: () => SystemDocumentApprovalRequestSerde.shape } },
    },
  },
});

async function tableExists(db: Connection, name: string): Promise<boolean> {
  const row = await db.get<{ readonly present: number | bigint }>(
    'SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = ?1 AND name = ?2) AS present',
    ['table', name],
  );
  return row !== undefined && (row.present === 1 || row.present === 1n);
}

/**
 * Aggregates all read-only mount-time conversation metadata in a single SQLite connection
 * acquisition plus in-memory approval registry reads, eliminating 7 separate IPC round-trips.
 */
export async function agentReadConversationBootstrap(
  store: AppStore,
  conversationId: string,
): Promise<ConversationBootstrap> {
  if (!conversationId || isNilUuid(conversationId)) {
    throw '无效的对话标识。';
  }
  let goalPolicy: ConversationGoalPolicy;
  let goal: ConversationGoalRecord | null;
  let goalHistory: readonly ConversationGoalHistoryRecord[];
  let webAccessPolicy: WebAccessPolicy;
  let subtasks: readonly ChildTaskSummary[];
  {
    await using guard = await store.connection();
    const db = guard.raw;
    goalPolicy = await getConversationGoalPolicyIn(db, conversationId);
    goal = await getConversationGoalIn(db, conversationId);
    goalHistory = await listConversationGoalHistoryIn(db, conversationId);
    webAccessPolicy = await getWebAccessPolicyIn(db, conversationId);
    subtasks = (await tableExists(db, 'agent_subtasks'))
      ? await listSubtasksIn(db, conversationId, 64)
      : [];
  }
  const pendingPluginToolApprovals = store.pluginToolApprovals().pending(conversationId);
  const pendingSystemDocumentApprovals = store.systemDocumentApprovals().pending(conversationId);
  return {
    schemaVersion: 1,
    conversationId,
    goalPolicy,
    goal,
    goalHistory,
    webAccessPolicy,
    subtasks,
    pendingPluginToolApprovals,
    pendingSystemDocumentApprovals,
  };
}
