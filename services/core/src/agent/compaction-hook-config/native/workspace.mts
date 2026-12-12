// Original compaction_hook_config/native/workspace.rs, c54f796. Lazy handle shares the original workspace host and writer owner.
import { ModelError } from '@research-assistant/agent-core/model';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import { compaction_hooks } from '@research-assistant/agent-core/context';
import type { HookProcessLauncher } from '../../compaction-hook-process.mts';
import type { StopHookLauncher } from '../../stop-hook-process.mts';
import type { AuthorizeHook, AuthorizeStopHook, WorkspaceShellHost } from '../../shell-tools/workspace-host.mts';

export abstract class HookWorkspaceSource {
  abstract prepare(record: SubmissionRecord, signal?: AbortSignal): Promise<HookWorkspace>;
  authorizeArtifactRead(_record: SubmissionRecord): void | Promise<void> {
    throw new compaction_hooks.HookContextError();
  }
}
export type NativeAuthorization = (scope: WorkspaceIdentity) => void | Promise<void>;

export class HookWorkspace {
  constructor(readonly directory: string, readonly launcherFactory: (authorize: AuthorizeHook) => HookProcessLauncher, readonly stopLauncherFactory: (authorize: AuthorizeStopHook) => StopHookLauncher) { }
  static async fromShellHost(host: WorkspaceShellHost, native: NativeAuthorization): Promise<HookWorkspace> {
    try {
      const directory = await host.hookWorkingDirectory();
      return new HookWorkspace(directory, handler => host.hookLauncher(async (scope, request) => {
        await native(scope);
        await handler(scope, request);
      }), handler => host.stopHookLauncher(async (scope, request) => {
        await native(scope);
        await handler(scope, request);
      }));
    } catch {
      throw new ModelError('Unavailable');
    }
  }
  launcher(authorize: AuthorizeHook) {
    return this.launcherFactory(authorize);
  }
  stopLauncher(authorize: AuthorizeStopHook) {
    return this.stopLauncherFactory(authorize);
  }
}
