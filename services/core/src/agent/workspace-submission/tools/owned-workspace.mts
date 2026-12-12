// Original one approved lazy owner supplies shell, review and compilation.
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../../../storage/index.mts';
import type { AgentSessionService } from '../../service.mts';
import { workspacePaths } from '../../context-session/permissions.mts';
import type { WorkspaceTools } from './workspace.mts';
import { forSubmission } from './shell.mts';
import { WorkspaceBuildTools } from '../../workspace-build-tools.mts';

export async function compose(store: AppStore, record: SubmissionRecord, sessions: AgentSessionService, workspace: WorkspaceTools) {
  if (workspacePaths(record) !== null)
    return [workspace, null, null] as const;
  const prepared = await forSubmission(store, record, sessions);
  if (prepared === null)
    return [workspace, null, null] as const;
  const [shell, host] = prepared;
  const builder = await WorkspaceBuildTools.forSubmission(store, record, sessions, host);
  return [workspace.withShellHost(host), shell, builder] as const;
}
