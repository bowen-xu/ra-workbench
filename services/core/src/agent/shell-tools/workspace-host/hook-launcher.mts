// Original hooks share the existing writer lease; launch admission cancellation cannot leave an unowned spawn.
import { AsyncMutex } from '../../../storage/synchronization.mts';
import { HookCommandError, type HookLaunchFuture } from '../../compaction-hook-process.mts';
import type { StopRequest } from '../../stop-hook-process.mts';
import type { CompactionHookRequest } from '@research-assistant/agent-core/context/compaction-hooks';
import type { WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import type { WorkspaceLease } from '../../workspace.mts';
import { prepareOfflineSandbox, type ProcessSpec, type ProcessLimits } from '../../process.mts';

export type AuthorizeHook = (scope: WorkspaceIdentity, request: CompactionHookRequest) => void | Promise<void>;
export type AuthorizeStopHook = (scope: WorkspaceIdentity, request: StopRequest) => void | Promise<void>;

export class Launcher<Request extends CompactionHookRequest | StopRequest> {
  constructor(private readonly lease: AsyncMutex<WorkspaceLease>, private readonly scope: WorkspaceIdentity, private readonly protectedPaths: string[], private readonly readOnly: string[], private readonly authorize: (scope: WorkspaceIdentity, request: Request) => void | Promise<void>, private readonly kind: 'compaction' | 'stop') { }
  async launch(request: Request, process: ProcessSpec, limits: ProcessLimits, signal?: AbortSignal): HookLaunchFuture {
    if (request.conversation_id !== this.scope.conversation_id || request.turn_id !== this.scope.turn_id || this.kind === 'compaction' && (request as CompactionHookRequest).operation_id === '00000000-0000-0000-0000-000000000000') {
      throw new HookCommandError();
    }
    return this.launchOwned(request, process, limits, signal);
  }
  private async launchOwned(request: Request, process: ProcessSpec, limits: ProcessLimits, signal?: AbortSignal) {
    const active = new Int32Array(new SharedArrayBuffer(4));
    Atomics.store(active, 0, 1);
    const cancel = () => Atomics.store(active, 0, 0);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted)
      cancel();
    const check = () => {
      if (Atomics.load(active, 0) === 0)
        throw new HookCommandError();
    };
    try {
      check();
      await this.authorize(this.scope, structuredClone(request));
      return await this.lease.run(async (lease) => {
        check();
        let work: string;
        try {
          work = await lease.workingDirectory();
          process = await prepareOfflineSandbox(process, {
            work,
            readOnly: this.readOnly,
            protected: this.protectedPaths,
            allowSystemMetadata: false,
          });
        } catch {
          throw new HookCommandError();
        }
        check();
        try {
          const execution = await lease.beginExecution();
          try {
            return await execution.spawnHook(process, limits);
          } catch (cause) {
            await execution[Symbol.asyncDispose]();
            throw cause;
          }
        } catch {
          throw new HookCommandError();
        }
      });
    } catch {
      throw new HookCommandError();
    } finally {
      signal?.removeEventListener('abort', cancel);
      cancel();
    }
  }
}
