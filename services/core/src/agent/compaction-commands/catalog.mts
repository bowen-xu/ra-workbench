// Original compaction_commands/catalog.rs, c54f796. Frozen model-visible schemas discard every prepared handler.
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../../storage/index.mts';
import type { AgentModelResolver } from '../model.mts';
import type { AgentSessionService } from '../service.mts';
import type { AgentExecutionProfile } from '../execution-profile.mts';
import { CompactionCommandError, isWorkspaceHost, type Host } from '../compaction-commands.mts';
import { compactionToolCatalog } from '../workspace-submission.mts';
import { RejectingToolExecutor } from '../composed-tools.mts';
import { registrationWithHooks, type HostTools } from '../host-execution.mts';
import { probeHostOfflineSandboxCapability } from '../process.mts';
import * as noteTools from '../note-tools.mts';
import * as skillApplication from '../skills/application.mts';
import { mcpRuntimeForConversation } from '../child-runtime.mts';
import * as spillTool from '../compaction-hook-spill/tool.mts';
import * as resourceTools from '../context-session/resource-tools.mts';

export async function prepare(store: AppStore, sessions: AgentSessionService, record: SubmissionRecord, models: AgentModelResolver, host: Host, profile: AgentExecutionProfile, namespaceTools: boolean): Promise<HostTools> {
  let registered: HostTools;
  if (isWorkspaceHost(host)) {
    try {
      registered = await compactionToolCatalog(store, structuredClone(record), sessions, models, host.resourceId, namespaceTools);
    } catch {
      throw new CompactionCommandError('ModelUnavailable');
    }
  } else {
    const definitions = host.kind === 'note' ? [...noteTools.definitions()] : [];
    let skills;
    try {
      skills = await skillApplication.tools(store, structuredClone(record));
    } catch {
      throw new CompactionCommandError('ModelUnavailable');
    }
    definitions.push(...skills.definitions());
    if (process.platform !== 'win32') {
      await using mcp = await mcpRuntimeForConversation(store, sessions, record.conversation_id, namespaceTools);
      if (mcp !== null)
        definitions.push(...mcp.definitions());
    }
    try {
      registered = await registrationWithHooks(store, structuredClone(record), sessions, new OwnedToolRegistration(definitions, new RejectingToolExecutor()));
    } catch {
      throw new CompactionCommandError('ModelUnavailable');
    }
  }
  let tools: OwnedToolRegistration;
  if ((await probeHostOfflineSandboxCapability()).available) {
    try {
      tools = spillTool.registration(store, structuredClone(record), profile, registered.workspace, registered.tools);
    } catch {
      throw new CompactionCommandError('ModelUnavailable');
    }
  } else {
    tools = registered.tools;
  }
  tools = await resourceTools.registration(store, structuredClone(record), tools);
  const [definitions] = tools.intoParts();
  return {
    tools: new OwnedToolRegistration(definitions, new RejectingToolExecutor()),
    workspace: registered.workspace,
  };
}
