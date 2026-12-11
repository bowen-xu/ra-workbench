// Original core/agent/host_execution/execution.rs, c54f796. macOS-only lazy host; never reruns a lost execution acknowledgement.
import { mkdir, realpath } from 'node:fs/promises';
import { RunError } from '@research-assistant/agent-core/runner';
import { ModelError } from '@research-assistant/agent-core/model';
import { compaction_hooks } from '@research-assistant/agent-core/context';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import { WorkspaceManifestSerde, type WorkspaceManifest, type WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../../storage/index.mts';
import type { AgentSessionService } from '../service.mts';
import { ProcessRegistry } from '../process.mts';
import { ShellTools, EXEC, type ShellRequest, type ExecRequest } from '../shell-tools.mts';
import { ShellHost } from '../shell-tools/host.mts';
import { WorkspaceShellHost, sameScope } from '../shell-tools/workspace-host.mts';
import { WorkspaceStore, fileVersion, sandbox } from '../workspace.mts';
import { freeze as freezeSkills } from '../skills/packages.mts';
import { HookWorkspace, type HookWorkspaceSource } from '../compaction-hook-config/native/workspace.mts';
import { HookCommandError } from '../compaction-hook-process.mts';
import { ComposedToolExecutor } from '../composed-tools.mts';
import { grantForStore, type HostTools } from '../host-execution.mts';

class Host extends ShellHost implements HookWorkspaceSource {
  private initialized: WorkspaceShellHost | null = null;
  private preparing: Promise<WorkspaceShellHost> | null = null;
  constructor(readonly store: AppStore, readonly record: SubmissionRecord, readonly manifest: WorkspaceManifest, readonly revision: string, readonly registry: ProcessRegistry) {
    super();
  }
  private async get(): Promise<WorkspaceShellHost> {
    if (this.initialized !== null)
      return this.initialized;
    if (this.preparing === null) {
      const operation = this.initialize();
      this.preparing = operation;
      void operation.then(host => {
        this.initialized = host;
        if (this.preparing === operation)
          this.preparing = null;
      }, () => {
        if (this.preparing === operation)
          this.preparing = null;
      });
    }
    return this.preparing;
  }
  private async initialize(): Promise<WorkspaceShellHost> {
    const { store, record, manifest, revision, registry } = this;
    if (await grantForStore(store, record) !== revision) {
      throw new RunError('ToolRejected');
    }
    let root = store.agentWorkspaceDirectory();
    try {
      await mkdir(root, { recursive: true });
      root = await realpath(root);
    } catch {
      throw new RunError('ToolRejected');
    }
    let workspaces;
    try {
      workspaces = await WorkspaceStore.open(root, async () => { });
    } catch {
      throw new RunError('ToolRejected');
    }
    let saved: {
      manifest_json: string;
    } | undefined;
    let guard;
    try {
      guard = await store.connection();
    } catch {
      throw new RunError('EventSink');
    }
    try {
      try {
        saved = await guard.raw.get('select manifest_json from agent_host_execution_workspaces where turn_id=?1', [record.turn_id]);
      } catch {
        throw new RunError('EventSink');
      }
    } finally {
      await guard.close();
    }
    let lease;
    if (saved !== undefined) {
      let previous: WorkspaceManifest;
      try {
        previous = WorkspaceManifestSerde.decode(Buffer.from(saved.manifest_json));
      } catch {
        throw new RunError('EventSink');
      }
      if (!ownedValueEqual(previous, manifest))
        throw new RunError('ToolRejected');
      try {
        lease = await workspaces.restore(manifest.identity);
      } catch {
        throw new RunError('ToolRejected');
      }
    } else {
      const inputs = record.input.context.map((context, index) => ({ path: `context/${index}.txt`, bytes: Buffer.from(context.text) }));
      try {
        lease = await workspaces.create(structuredClone(manifest), inputs);
      } catch {
        throw new RunError('ToolRejected');
      }
      try {
        guard = await store.connection();
      } catch {
        throw new RunError('EventSink');
      }
      try {
        try {
          await guard.raw.run('insert into agent_host_execution_workspaces(turn_id,manifest_json,grant_revision) values(?1,?2,?3)', [record.turn_id, Buffer.from(WorkspaceManifestSerde.encode(manifest)).toString('utf8'), revision]);
        } catch {
          throw new RunError('EventSink');
        }
      } finally {
        await guard.close();
      }
    }
    let work;
    try {
      work = await lease.workingDirectory();
    } catch {
      throw new RunError('ToolRejected');
    }
    const readOnly = await freezeSkills(store, record, work);
    const protectedPaths = await sandbox.protectedPaths(store, work);
    const expected = structuredClone(manifest.identity);
    const authorize = async (scope: WorkspaceIdentity, _request: ShellRequest): Promise<void> => {
      if (!sameScope(scope, expected))
        throw new RunError('ToolRejected');
      if (await grantForStore(store, record) !== revision) {
        throw new RunError('ToolRejected');
      }
    };
    return (await WorkspaceShellHost.new(lease, registry, protectedPaths, authorize)).withReadOnly(readOnly);
  }
  async authorize(scope: WorkspaceIdentity, request: ShellRequest): Promise<void> {
    return (await this.get()).authorize(scope, request);
  }
  async launch(registry: ProcessRegistry, scope: WorkspaceIdentity, request: ExecRequest): Promise<string> {
    return (await this.get()).launch(registry, scope, request);
  }
  async authorizeArtifactRead(record: SubmissionRecord): Promise<void> {
    if (!ownedValueEqual(record, this.record)) {
      throw new compaction_hooks.HookContextError();
    }
    let revision: string | null;
    try {
      revision = await grantForStore(this.store, record);
    } catch {
      throw new compaction_hooks.HookContextError();
    }
    if (revision !== this.revision)
      throw new compaction_hooks.HookContextError();
  }
  async prepare(record: SubmissionRecord): Promise<HookWorkspace> {
    if (!ownedValueEqual(record, this.record))
      throw new ModelError('Unavailable');
    let host;
    try {
      host = await this.get();
    } catch {
      throw new ModelError('Unavailable');
    }
    const expected = structuredClone(this.manifest.identity);
    const { store, revision } = this;
    return HookWorkspace.fromShellHost(host, async (scope) => {
      if (!sameScope(scope, expected))
        throw new HookCommandError();
      let actual: string | null;
      try {
        actual = await grantForStore(store, record);
      } catch {
        throw new HookCommandError();
      }
      if (actual !== revision)
        throw new HookCommandError();
    });
  }
}

export async function registration(store: AppStore, record: SubmissionRecord, sessions: AgentSessionService, existing: OwnedToolRegistration): Promise<OwnedToolRegistration> {
  return (await registrationWithHooks(store, record, sessions, existing)).tools;
}

export async function registrationWithHooks(store: AppStore, record: SubmissionRecord, sessions: AgentSessionService, existing: OwnedToolRegistration): Promise<HostTools> {
  const frozen = structuredClone(record);
  const revision = await grantForStore(store, frozen);
  if (revision === null)
    return { tools: existing, workspace: null };
  const files = frozen.input.context.map((context, index) => ({
    file: {
      path: `context/${index}.txt`,
      version: fileVersion(Buffer.from(context.text), false),
    },
    source: {
      resource_id: context.sourceId,
      revision: context.revision,
      editor: null,
    },
  }));
  const manifest: WorkspaceManifest = {
    schema_version: 1,
    identity: {
      lease_id: frozen.turn_id,
      conversation_id: frozen.conversation_id,
      turn_id: frozen.turn_id,
      environment_id: `host:${frozen.conversation_id}`,
    },
    files,
  };
  const registry = sessions.processes();
  const scope = structuredClone(manifest.identity);
  let mapping = record.input.context.map((context, index) => `\n- ${context.sourceId}: context/${index}.txt`).join('');
  const host = new Host(store, record, manifest, revision, registry);
  const shell = new ShellTools(registry, scope, host);
  const [frozenDefinitions, executor] = existing.intoParts();
  const definitions = [...frozenDefinitions];
  const shellDefinitions = shell.definitions().map(definition => ({ ...definition }));
  mapping = `\nFrozen host resources in this isolated working directory:${mapping}\nSkill packages are read-only at the executionDirectory reported by read_skill. Missing dependencies must be reported; do not modify the host resources.`;
  for (const definition of shellDefinitions) {
    if (definition.name === EXEC)
      definition.description += mapping;
  }
  const combined = new ComposedToolExecutor(executor, [...definitions], shell, [...shellDefinitions]);
  definitions.push(...shellDefinitions);
  return { tools: OwnedToolRegistration.new(definitions, combined), workspace: host };
}
