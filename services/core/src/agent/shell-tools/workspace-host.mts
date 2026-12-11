// Original macOS production shell boundary: frozen lease, current durable consent, offline sandbox and bounded registry.
import { dirname, join } from 'node:path';
import { RunError } from '@research-assistant/agent-core/runner';
import type { WorkspaceIdentity, FileChange } from '@research-assistant/agent-core/workspace';
import { AsyncMutex } from '../../storage/synchronization.mts';
import { intoDatabase, type IntoDatabase } from '../../data-interface/database.mts';
import type { ShellRequest, ExecRequest } from '../shell-tools.mts';
import { ShellHost } from './host.mts';
import { ProcessRegistry, ProcessError, prepareOfflineSandbox, type ProcessSpec } from '../process.mts';
import type { WorkspaceLease } from '../workspace.mts';
import * as executionWorkspaces from '../repository/execution-workspaces.mts';
import { Launcher, type AuthorizeHook, type AuthorizeStopHook } from './workspace-host/hook-launcher.mts';

export type { AuthorizeHook, AuthorizeStopHook };
export type AuthorizeShell = (scope: WorkspaceIdentity, request: ShellRequest) => void | Promise<void>;
/** The scope of the workspace's session, as the package providing the conversation's kind confirms it before the guard that authorizes; the caller supplies it from its store, because the host has the connection alone. */
export type ConfirmWorkspace = () => Promise<executionWorkspaces.ConfirmedWorkspace>;
/** The ask, refused the way the guard's own authorization refuses: a scope not confirmed is the rejection the caller names; a check that cannot be made is `EventSink`. */
async function confirmed(confirm: ConfirmWorkspace, rejected: 'ToolRejected'): Promise<executionWorkspaces.ConfirmedWorkspace> {
  try {
    return await confirm();
  } catch (cause) {
    throw new RunError((cause as {
      code?: string;
    })?.code === 'Storage' ? 'EventSink' : rejected);
  }
}
export const sameScope = (a: WorkspaceIdentity, b: WorkspaceIdentity) => a.lease_id === b.lease_id && a.conversation_id === b.conversation_id && a.turn_id === b.turn_id && a.environment_id === b.environment_id;

export class WorkspaceShellHost extends ShellHost {
  private readOnly: string[] = [];
  private constructor(readonly lease: AsyncMutex<WorkspaceLease>, readonly registry: ProcessRegistry, readonly identity: WorkspaceIdentity, readonly protectedPaths: string[], readonly authorization: AuthorizeShell) {
    super();
  }
  hookWorkingDirectory() {
    return this.lease.run(async (lease) => {
      try {
        return await lease.workingDirectory();
      } catch {
        throw new RunError('ToolRejected');
      }
    });
  }
  hookLauncher(authorize: AuthorizeHook) {
    return new Launcher(this.lease, this.identity, this.protectedPaths, this.readOnly, authorize, 'compaction');
  }
  stopHookLauncher(authorize: AuthorizeStopHook) {
    return new Launcher(this.lease, this.identity, this.protectedPaths, this.readOnly, authorize, 'stop');
  }
  static async fromApprovedBinding(lease: WorkspaceLease, registry: ProcessRegistry, protectedPaths: string[], connection: IntoDatabase, binding: executionWorkspaces.Binding, confirm: ConfirmWorkspace) {
    return consumeLease(lease, async () => {
      const db = intoDatabase(connection);
      const manifest = structuredClone(lease.manifest());
      const first = await confirmed(confirm, 'ToolRejected');
      await db.withGuard(async (guard) => {
        try {
          await executionWorkspaces.authorize(guard.raw, binding, manifest, first);
        } catch {
          throw new RunError('ToolRejected');
        }
      });
      const authorize: AuthorizeShell = async (scope) => {
        if (!sameScope(scope, manifest.identity))
          throw new RunError('ToolRejected');
        const confirmedScope = await confirmed(confirm, 'ToolRejected');
        await db.withGuard(async (guard) => {
          try {
            await executionWorkspaces.authorize(guard.raw, binding, manifest, confirmedScope);
          } catch (cause) {
            throw new RunError((cause as {
              kind?: string;
            })?.kind === 'Storage' ? 'EventSink' : 'ToolRejected');
          }
        });
      };
      return WorkspaceShellHost.new(lease, registry, protectedPaths, authorize);
    });
  }
  static async fromApprovedGeneration(lease: WorkspaceLease, registry: ProcessRegistry, protectedPaths: string[], connection: IntoDatabase, binding: executionWorkspaces.Binding, generation: number, predecessor: string, confirm: ConfirmWorkspace) {
    return consumeLease(lease, async () => {
      const db = intoDatabase(connection);
      const manifest = structuredClone(lease.manifest());
      const first = await confirmed(confirm, 'ToolRejected');
      await db.withGuard(async (guard) => {
        try {
          await executionWorkspaces.generation.authorize(guard.raw, binding, generation, predecessor, manifest, first);
        } catch {
          throw new RunError('ToolRejected');
        }
      });
      const authorize: AuthorizeShell = async (scope) => {
        if (!sameScope(scope, manifest.identity))
          throw new RunError('ToolRejected');
        const confirmedScope = await confirmed(confirm, 'ToolRejected');
        await db.withGuard(async (guard) => {
          try {
            await executionWorkspaces.generation.authorize(guard.raw, binding, generation, predecessor, manifest, confirmedScope);
          } catch (cause) {
            throw new RunError((cause as {
              kind?: string;
            })?.kind === 'Storage' ? 'EventSink' : 'ToolRejected');
          }
        });
      };
      return WorkspaceShellHost.new(lease, registry, protectedPaths, authorize);
    });
  }
  static async new(lease: WorkspaceLease, registry: ProcessRegistry, protectedPaths: readonly string[], authorize: AuthorizeShell) {
    return consumeLease(lease, async () => {
      if (protectedPaths.length === 0)
        throw new RunError('ToolRejected');
      let work: string;
      try {
        work = await lease.workingDirectory();
      } catch {
        throw new RunError('ToolRejected');
      }
      const parent = dirname(work);
      const protected_ = [
        ...protectedPaths,
        ...['base', 'manifest.json', 'owner.lock', 'execution.json', 'ready'].map(name => join(parent, name)),
      ];
      try {
        await prepareOfflineSandbox(WorkspaceShellHost.spec(work, 'true'), {
          work,
          readOnly: [],
          protected: protected_,
          allowSystemMetadata: false,
        });
      } catch {
        throw new RunError('ToolRejected');
      }
      return new WorkspaceShellHost(new AsyncMutex(lease), registry, structuredClone(lease.manifest().identity), protected_, authorize);
    });
  }
  async withReadOnly(paths: string[]) {
    await this.lease.run(async (lease) => {
      let work: string;
      try {
        work = await lease.workingDirectory();
        await prepareOfflineSandbox(WorkspaceShellHost.spec(work, 'true'), {
          work,
          readOnly: paths,
          protected: this.protectedPaths,
          allowSystemMetadata: false,
        });
      } catch {
        throw new RunError('ToolRejected');
      }
    });
    this.readOnly = paths;
    return this;
  }
  static spec(work: string, command: string): ProcessSpec {
    return {
      program: '/bin/sh',
      arguments: ['-c', command],
      directory: work,
      environment: new Map([['PATH', '/usr/bin:/bin:/usr/sbin:/sbin'], ['TERM', 'xterm-256color']]),
    };
  }
  changes(): Promise<FileChange[]> {
    return this.inspectOwned(async (lease) => {
      try {
        return await lease.changes();
      } catch {
        throw new RunError('EventSink');
      }
    });
  }
  inspectOwned<T>(read: (lease: WorkspaceLease) => T | Promise<T>) {
    return this.lease.run(async (lease) => read(lease));
  }
  withOwnedLeaseMut<T>(operation: (lease: WorkspaceLease) => T | Promise<T>) {
    return this.lease.run(async (lease) => operation(lease));
  }
  async authorize(scope: WorkspaceIdentity, request: ShellRequest) {
    if (!sameScope(scope, this.identity))
      throw new RunError('ToolRejected');
    await this.authorization(scope, request);
  }
  async launch(registry: ProcessRegistry, scope: WorkspaceIdentity, request: ExecRequest) {
    if (!sameScope(scope, this.identity) || registry !== this.registry) {
      throw new RunError('ToolRejected');
    }
    await this.authorization(scope, { kind: 'exec', request: structuredClone(request) });
    return this.lease.run(async (lease) => {
      let work: string;
      try {
        work = await lease.workingDirectory();
      } catch {
        throw new RunError('EventSink');
      }
      let spec: ProcessSpec;
      try {
        spec = await prepareOfflineSandbox(WorkspaceShellHost.spec(work, request.command), {
          work,
          readOnly: this.readOnly,
          protected: this.protectedPaths,
          allowSystemMetadata: false,
        });
      } catch {
        throw new RunError('ToolRejected');
      }
      try {
        return await registry.start(scope, async () => {
          const execution = await lease.beginExecution();
          return execution.spawn(spec, {
            retainedBytes: 16 * 1024,
            executionTimeout: 300000,
            drainTimeout: 5000,
          }, request.terminal ? { rows: 24, columns: 80 } : null);
        });
      } catch {
        throw new RunError('EventSink');
      }
    });
  }
}
// Rust constructors take WorkspaceLease by value: every failed admission drops it.
async function consumeLease<T>(lease: WorkspaceLease, create: () => Promise<T>): Promise<T> {
  try {
    return await create();
  } catch (cause) {
    try {
      await lease.close();
    } catch (cleanup) {
      throw new AggregateError([cause, cleanup], 'workspace_shell_admission_cleanup_failed', { cause });
    }
    throw cause;
  }
}
