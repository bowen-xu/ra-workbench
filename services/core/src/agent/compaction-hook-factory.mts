// Original core/agent/compaction_hook_factory.rs, c54f796. All preparation I/O belongs to the admitted task.
import type { compaction_hooks } from '@research-assistant/agent-core/context';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AgentHost } from './model.mts';
import type { HookWorkspaceSource } from './compaction-hook-config/native/workspace.mts';

export type PreparedCompactionHooks = compaction_hooks.CompactionHooks | null;
export type HookWorkspaceHandle = HookWorkspaceSource | null;

export interface CompactionHookFactory {
  prepare(host: AgentHost, record: SubmissionRecord, signal?: AbortSignal): Promise<PreparedCompactionHooks>;
}
