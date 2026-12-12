// Reuse the workspace catalog; compaction receives a rejecting executor and the same hook workspace.
import type { AppStore } from '../../storage/index.mts';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import { RejectingToolExecutor } from '../composed-tools.mts';
import type { HostTools } from '../host-execution.mts';
import type { AgentModelResolver } from '../model.mts';
import type { AgentSessionService } from '../service.mts';
import { SqliteConversationCatalog } from '../repository/catalog.mts';
import { WorkspaceSubmissionService } from '../workspace-submission.mts';
import { mcpRuntimeForConversation } from '../child-runtime.mts';
import * as tools from './tools.mts';

export async function compactionToolCatalog(store: AppStore, record: SubmissionRecord, sessions: AgentSessionService, models: AgentModelResolver, resourceId: string, namespaceTools: boolean): Promise<HostTools> {
  await using mcp = await mcpRuntimeForConversation(store, sessions, record.conversation_id, namespaceTools);
  const child: tools.ChildSpawnContext = {
    store,
    catalog: SqliteConversationCatalog.fromAppStore(store),
    service: WorkspaceSubmissionService.fromAppStore(store),
    models,
    sessions,
    parentConversationId: record.conversation_id,
    parentTurnId: record.turn_id,
    contextSnapshotId: record.context_snapshot_id,
    resourceId,
    approvedServers: mcp?.approvedServers() ?? new Set<string>(),
  };
  const prepared = await tools.forSubmissionWithMcpAndChild(store, record, sessions, mcp, child);
  return {
    tools: new OwnedToolRegistration(prepared.definitions(), new RejectingToolExecutor()),
    workspace: prepared.hookWorkspace(),
  };
}
