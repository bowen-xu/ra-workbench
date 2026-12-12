import { Scope } from '../../workspace-commands.mts';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
// Original lazy shared execution-copy owner. Successor uncertainty closes re-entry until the same identity is recovered.
import { randomUUID } from 'node:crypto';
import { RunError } from '@research-assistant/agent-core/runner';
import { ModelError } from '@research-assistant/agent-core/model';
import { SubmissionError, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { FileChange, WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import { HookContextError } from '@research-assistant/agent-core/context/compaction-hooks';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import { AsyncMutex } from '../../../storage/synchronization.mts';
import type { AgentSessionService } from '../../service.mts';
import type { ProcessRegistry } from '../../process.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import type { Binding } from '../../repository/execution-workspaces.mts';
import { ShellTools, type ExecRequest, type ShellRequest } from '../../shell-tools.mts';
import { WorkspaceShellHost } from '../../shell-tools/workspace-host.mts';
import type { ChangeContent, WorkspaceLease } from '../../workspace.mts';
import { WorkspaceSubmissionService, WorkspaceSubmissionError } from '../../workspace-submission.mts';
import type { WorkspaceReview, WorkspaceError } from '../workspace.mts';
import { bindingEqual } from '../workspace.mts';
import { freeze } from '../../skills/packages.mts';
import type { SuccessorRequest } from '../../workspace-delivery-tool.mts';
import { originalGrant, generationGrant } from '../../text-tools/file-workspace.mts';
import { workspaceSessionKind } from '../../workspace-scope.mts';
import { HookWorkspace } from '../../compaction-hook-config/native.mts';
import { HookCommandError } from '../../compaction-hook-process.mts';
import { OwnedTask } from '../../../runtime-plugins/native/owned-task.mts';
import { protectedPaths } from '../../workspace/sandbox.mts';
import { transitionError } from './shell/transition-diagnostic.mts';
import { confirmBoundWorkspace, confirmSubmissionWorkspace, type ConfirmedScope } from '../../workspace-scope.mts';

interface Successor {
  host: WorkspaceShellHost;
  binding: Binding;
  generation: number;
  predecessor: string;
}
type CurrentWorkspace = readonly [WorkspaceShellHost, Binding, readonly [number, string] | null];

export class Host {
  private initialHost: WorkspaceShellHost | null = null;
  private hostInit: Promise<WorkspaceShellHost> | null = null;
  executionRequested = false;
  successor: Successor | null = null;
  readonly transition = new AsyncMutex(undefined);
  sealed = false;
  transitionUncertain = false;
  transitionRequest: SuccessorRequest | null = null;
  constructor(readonly store: AppStore, readonly binding: Binding, readonly record: SubmissionRecord, readonly registry: ProcessRegistry) { }
  requiresFinalization() {
    return this.initialHost !== null && this.executionRequested;
  }
  async hasChangesForFinalization() {
    const current = this.currentExisting();
    if (current === null)
      return false;
    return current[0].inspectOwned(async (lease) => {
      try {
        return (await lease.changes()).length !== 0;
      } catch {
        throw new RunError('ToolOutcomeUnknown');
      }
    });
  }
  async releaseForFinalization() {
    const current = this.currentExisting();
    if (current === null)
      return false;
    const [host, binding, generation] = current;
    const released = await host.inspectOwned(async (lease) => {
      try {
        await lease.changes();
      } catch {
        throw new RunError('ToolRejected');
      }
      try {
        this.registry.ensureScopeEmpty(lease.manifest().identity);
      } catch {
        throw new RunError('ToolOutcomeUnknown');
      }
      const confirmed = await this.confirmed(binding).catch(() => {
        throw new RunError('ToolRejected');
      });
      const db = await this.store.connection().catch(() => {
        throw new RunError('EventSink');
      });
      try {
        try {
          await db.raw.exec('begin');
        } catch {
          throw new RunError('EventSink');
        }
        try {
          try {
            if (generation !== null) {
              await executionWorkspaces.generation.authorize(db.raw, binding, generation[0], generation[1], lease.manifest(), confirmed);
              await executionWorkspaces.generation.revokeBindingIn(db.raw, binding, generation[0], generation[1]);
            } else {
              await executionWorkspaces.authorize(db.raw, binding, lease.manifest(), confirmed);
              await executionWorkspaces.revokeBindingIn(db.raw, binding);
            }
          } catch {
            throw new RunError('ToolRejected');
          }
          try {
            await db.raw.exec('commit');
          } catch {
            throw new RunError('EventSink');
          }
        } finally {
          if (db.raw.inTransaction) {
            try {
              await db.raw.exec('rollback');
            } catch { }
          }
        }
      } finally {
        await db.close();
      }
      try {
        await lease.releaseForDelivery();
      } catch {
        throw new RunError('ToolRejected');
      }
      return true;
    });
    this.sealed = true;
    return released;
  }
  review(): Promise<WorkspaceReview | null> {
    return this.inspect((service, db, binding, lease, confirmed) => service.reviewOwnedWorkspaceBinding(confirmed, db, binding, lease));
  }
  read(expected: FileChange): Promise<ChangeContent | null> {
    return this.inspect((service, db, binding, lease, confirmed) => service.readOwnedWorkspaceChangeBinding(confirmed, db, binding, lease, expected));
  }
  /** The scope of this workspace's session, as the package confirms it before a transaction. */
  private confirmed(binding: Binding): Promise<ConfirmedScope> {
    return confirmBoundWorkspace({ store: this.store }, binding);
  }
  private async inspect<T>(read: (service: WorkspaceSubmissionService, db: Connection, binding: Binding, lease: WorkspaceLease, confirmed: ConfirmedScope) => Promise<T>) {
    const current = this.currentExisting();
    if (current === null)
      return null;
    const [host, binding] = current;
    return host.inspectOwned(async (lease) => {
      const confirmed = await this.confirmed(binding).catch(() => {
        throw new RunError('ToolRejected');
      });
      const db = await this.store.connection().catch(() => {
        throw new RunError('EventSink');
      });
      try {
        try {
          await db.raw.exec('begin');
        } catch {
          throw new RunError('EventSink');
        }
        try {
          try {
            return await read(WorkspaceSubmissionService.fromAppStore(this.store), db.raw, binding, lease, confirmed);
          } catch {
            throw new RunError('ToolRejected');
          }
        } finally {
          if (db.raw.inTransaction) {
            try {
              await db.raw.exec('rollback');
            } catch { }
          }
        }
      } finally {
        await db.close();
      }
    });
  }
  async get() {
    if (this.initialHost !== null)
      return this.initialHost;
    if (this.hostInit !== null)
      return this.hostInit;
    const task = new OwnedTask(async () => {
      let prepared;
      try {
        prepared = await WorkspaceSubmissionService.fromAppStore(this.store).restoreWorkspace({
          conversation_id: this.binding.conversation_id,
          request_id: this.binding.request_id,
          resource_id: this.binding.resource_id,
        }, this.binding.context_snapshot_id);
      } catch {
        throw new RunError('ToolRejected');
      }
      if (!bindingEqual(prepared.binding, this.binding)) {
        await prepared.lease[Symbol.asyncDispose]();
        throw new RunError('ToolRejected');
      }
      let retained = false;
      try {
        let work;
        try {
          work = await prepared.lease.workingDirectory();
        } catch {
          throw new RunError('ToolRejected');
        }
        const protectedRoots = await protectedPaths(this.store, work);
        const readOnly = await freeze(this.store, this.record, work);
        const host = (await WorkspaceShellHost.fromApprovedBinding(prepared.lease, this.registry, protectedRoots, this.store.sharedAgentConnection(), prepared.binding, () => this.confirmed(prepared.binding))).withReadOnly(readOnly);
        retained = true;
        return host;
      } finally {
        if (!retained)
          await prepared.lease[Symbol.asyncDispose]();
      }
    });
    this.hostInit = task.take().then(host => {
      this.initialHost = host;
      this.hostInit = null;
      return host;
    }, cause => {
      this.hostInit = null;
      if (cause instanceof RunError)
        throw cause;
      throw new RunError('EventSink');
    });
    return this.hostInit;
  }
  currentExisting(): CurrentWorkspace | null {
    if (this.successor !== null) {
      return [this.successor.host, this.successor.binding, [this.successor.generation, this.successor.predecessor]];
    }
    return this.initialHost === null ? null : [this.initialHost, this.binding, null];
  }
  async current(): Promise<CurrentWorkspace> {
    if (!this.sealed) {
      const current = this.currentExisting();
      if (current !== null)
        return current;
      return [await this.get(), this.binding, null];
    }
    return this.transition.run(async () => {
      if (!this.sealed) {
        const current = this.currentExisting();
        if (current === null)
          throw new RunError('ToolRejected');
        return current;
      }
      if (this.transitionUncertain) {
        throw this.transitionError('original_attempt_unconfirmed');
      }
      this.transitionUncertain = true;
      const previous = this.currentExisting();
      if (previous === null)
        throw new RunError('ToolRejected');
      const generation = previous[2] === null ? 1 : Math.min(4294967295, previous[2][0] + 1);
      const leaseId = randomUUID();
      let predecessor;
      const confirmed = await this.confirmed(previous[1]).catch(() => {
        throw new RunError('ToolOutcomeUnknown');
      });
      const db = await this.store.connection().catch(() => {
        throw new RunError('EventSink');
      });
      try {
        try {
          predecessor = await executionWorkspaces.generation.confirmedPredecessor(db.raw, previous[1], generation, leaseId, confirmed);
        } catch {
          throw new RunError('ToolOutcomeUnknown');
        }
      } finally {
        await db.close();
      }
      const prior = previous[1];
      const request: SuccessorRequest = {
        requestId: randomUUID(),
        scope: new Scope(prior.conversation_id, prior.request_id, prior.resource_id, prior.context_snapshot_id),
        turnId: prior.turn_id,
        generation,
        predecessorDeliveryId: predecessor,
        leaseId,
      };
      this.transitionRequest = request;
      let confirmation;
      try {
        confirmation = await this.store.workspaceDeliveryTools().requestSuccessor(request);
      } catch {
        throw this.transitionError('file_owner_result_unconfirmed');
      }
      let binding;
      try {
        binding = confirmation.binding();
      } catch {
        throw this.transitionError('confirmation_invalid');
      }
      let prepared;
      try {
        prepared = await WorkspaceSubmissionService.fromAppStore(this.store).restoreNextWorkspace({
          conversation_id: binding.conversation_id,
          request_id: binding.request_id,
          resource_id: binding.resource_id,
        }, binding.context_snapshot_id, generation, predecessor, leaseId);
      } catch {
        throw this.transitionError('workspace_restore_unconfirmed');
      }
      if (!bindingEqual(prepared.binding, binding)) {
        await prepared.lease[Symbol.asyncDispose]();
        throw this.transitionError('workspace_identity_changed');
      }
      const task = new OwnedTask(async () => {
        let retained = false;
        try {
          let work;
          try {
            work = await prepared.lease.workingDirectory();
          } catch {
            throw new RunError('ToolRejected');
          }
          const protectedRoots = await protectedPaths(this.store, work);
          const readOnly = await freeze(this.store, this.record, work);
          const host = (await WorkspaceShellHost.fromApprovedGeneration(prepared.lease, this.registry, protectedRoots, this.store.sharedAgentConnection(), prepared.binding, generation, predecessor, () => this.confirmed(prepared.binding))).withReadOnly(readOnly);
          retained = true;
          return host;
        } finally {
          if (!retained)
            await prepared.lease[Symbol.asyncDispose]();
        }
      });
      let host;
      try {
        host = await task.take();
      } catch {
        throw this.transitionError('workspace_owner_unconfirmed');
      }
      this.successor = {
        host,
        binding,
        generation,
        predecessor,
      };
      this.sealed = false;
      this.transitionUncertain = false;
      this.transitionRequest = null;
      return [host, binding, [generation, predecessor]];
    });
  }
  transitionError(cause: string) {
    return transitionError(this, cause);
  }
  async scope(_scope: WorkspaceIdentity) {
    const [, binding] = await this.current();
    return {
      conversation_id: binding.conversation_id,
      turn_id: binding.turn_id,
      lease_id: binding.lease_id,
      environment_id: `${workspaceSessionKind(this.store)}:${binding.resource_id}`,
    };
  }
  async authorize(scope: WorkspaceIdentity, request: ShellRequest) {
    this.executionRequested = true;
    return (await this.current())[0].authorize(scope, request);
  }
  async launch(registry: ProcessRegistry, scope: WorkspaceIdentity, request: ExecRequest) {
    this.executionRequested = true;
    return (await this.current())[0].launch(registry, scope, request);
  }
  private sameRecord(record: SubmissionRecord) {
    return ownedValueEqual(record, this.record);
  }
  currentLease(record: SubmissionRecord) {
    if (!this.sameRecord(record))
      throw new RunError('ToolRejected');
    return this.currentExisting()?.[1].lease_id ?? null;
  }
  async workspace(record: SubmissionRecord) {
    if (!this.sameRecord(record))
      throw new RunError('ToolRejected');
    const [host, binding, generation] = await this.current();
    return {
      host,
      binding,
      grant: generation === null ? originalGrant() : generationGrant(generation[0], generation[1]),
    };
  }
  async authorizeArtifactRead(record: SubmissionRecord) {
    if (!this.sameRecord(record))
      throw new HookContextError();
    const confirmed = await this.confirmed(this.binding).catch(() => {
      throw new HookContextError();
    });
    const db = await this.store.connection().catch(() => {
      throw new HookContextError();
    });
    try {
      let saved;
      try {
        saved = await executionWorkspaces.read(db.raw, this.binding.conversation_id, this.binding.request_id, confirmed);
      } catch {
        throw new HookContextError();
      }
      if (saved === null || !bindingEqual(saved[0], this.binding)) {
        throw new HookContextError();
      }
      try {
        await executionWorkspaces.authorize(db.raw, saved[0], saved[1], confirmed);
      } catch {
        throw new HookContextError();
      }
    } finally {
      await db.close();
    }
  }
  async prepare(record: SubmissionRecord) {
    if (!this.sameRecord(record))
      throw new ModelError('Unavailable');
    this.executionRequested = true;
    let host;
    try {
      host = await this.get();
    } catch {
      throw new ModelError('Unavailable');
    }
    return HookWorkspace.fromShellHost(host, async (scope) => {
      const confirmed = await this.confirmed(this.binding).catch(() => {
        throw new HookCommandError();
      });
      const db = await this.store.connection().catch(() => {
        throw new HookCommandError();
      });
      try {
        let saved;
        try {
          saved = await executionWorkspaces.read(db.raw, this.binding.conversation_id, this.binding.request_id, confirmed);
        } catch {
          throw new HookCommandError();
        }
        if (saved === null || !bindingEqual(saved[0], this.binding) || saved[1].identity.lease_id !== scope.lease_id || saved[1].identity.conversation_id !== scope.conversation_id || saved[1].identity.turn_id !== scope.turn_id || saved[1].identity.environment_id !== scope.environment_id) {
          throw new HookCommandError();
        }
        try {
          await executionWorkspaces.authorize(db.raw, saved[0], saved[1], confirmed);
        } catch {
          throw new HookCommandError();
        }
      } finally {
        await db.close();
      }
    });
  }
}
/** A scope the package does not confirm leaves the submission without this tool; anything else is the refusal its own read gave. */
const refusal = (cause: unknown) => {
  if (!(cause instanceof executionWorkspaces.WorkspaceError))
    throw cause;
  if (cause.code === 'Denied')
    return { Ok: null } as const;
  throw new WorkspaceSubmissionError('Unavailable');
};

export async function forSubmission(store: AppStore, record: SubmissionRecord, sessions: AgentSessionService) {
  const task = new OwnedTask(async () => {
    try {
      let confirmed;
      try {
        confirmed = await confirmSubmissionWorkspace({ store }, record);
      } catch (cause) {
        return refusal(cause);
      }
      const db = await store.connection().catch(() => {
        throw new WorkspaceSubmissionError('Unavailable');
      });
      try {
        let saved;
        try {
          saved = await executionWorkspaces.read(db.raw, record.conversation_id, record.request_id, confirmed);
        } catch (cause) {
          return refusal(cause);
        }
        if (saved === null)
          return { Ok: null } as const;
        const [binding, manifest] = saved;
        if (binding.turn_id !== record.turn_id || binding.context_snapshot_id !== record.context_snapshot_id) {
          throw new WorkspaceSubmissionError('Input', new SubmissionError('Conflict'));
        }
        try {
          await executionWorkspaces.authorize(db.raw, binding, manifest, confirmed);
          return { Ok: { binding, scope: manifest.identity } } as const;
        } catch (cause) {
          return refusal(cause);
        }
      } finally {
        await db.close();
      }
    } catch (cause) {
      if (cause instanceof WorkspaceSubmissionError)
        return { Err: cause } as const;
      throw cause;
    }
  });
  let result;
  try {
    result = await task.take();
  } catch {
    throw new WorkspaceSubmissionError('Unavailable');
  }
  if ('Err' in result)
    throw result.Err;
  if (result.Ok === null)
    return null;
  const registry = sessions.processes();
  const host = new Host(store, result.Ok.binding, record, registry);
  return [new ShellTools(registry, result.Ok.scope, host), host] as const;
}
