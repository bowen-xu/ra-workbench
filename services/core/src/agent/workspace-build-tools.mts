/** Generic sandboxed workspace build tool driven by a plugin-declared
 * `agent.submissionKinds[].workspaceBuild` spec. Core owns workspace lease
 * authorization, offline sandbox process execution, ephemeral output cleanup,
 * and bounded artifact retention; the plugin owns toolchain detection, recipe
 * planning, and diagnostic parsing via read-only backend operations. */
import { randomUUID } from 'node:crypto';
import { access, copyFile, lstat, mkdir, open, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, parse } from 'node:path';
import { ownedValueEqual, isJsonObject } from '@research-assistant/agent-core/primitives';
import { RunError, ToolExecutor, ToolNameResolution, ToolOutcomeDiagnostic, type ToolOutput } from '@research-assistant/agent-core/runner';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import { SubmissionError, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import { validatePath, WorkspaceManifestSerde, type WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import { decodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import type { PluginWorkspaceBuildSpec } from '../plugin-data/submission-kinds.mts';
import { PluginDeclaredError } from '../plugin-data/errors.mts';
import { bindingKind, type SessionKindProvider, type SessionKindRunner } from './session-kinds.mts';
import type { AgentSessionService } from './service.mts';
import { LeaseError, type WorkspaceLease } from './workspace.mts';
import { ProcessError, prepareOfflineSandbox, type ProcessOutcome, type ProcessRegistry, type RetainedOutput } from './process.mts';
import { protectedPaths } from './workspace/sandbox.mts';
import * as executionWorkspaces from './repository/execution-workspaces.mts';
import type { Binding } from './repository/execution-workspaces.mts';
import * as submissions from './repository/submissions.mts';
import { confirmBoundWorkspace, confirmSubmissionWorkspace } from './workspace-scope.mts';
import { OwnedTask } from '../runtime-plugins/native/owned-task.mts';
import { jsonText } from './text-tools/json.mts';
import type { Host } from './workspace-submission/tools/shell.mts';
import { bindingEqual } from './workspace-submission/workspace.mts';
import { requiredResourceOf } from './workspace-submission/scope.mts';
import { WorkspaceSubmissionError } from './workspace-submission.mts';

const OUTPUT_LIMIT = 12000;
const MAX_ARGUMENT_BYTES = 64 * 1024;
const MAX_ARTIFACT_BYTES = 256n * 1024n * 1024n;
const RESULT_TTL_SECONDS = 3600n;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const ALLOWED_PLAN_ENV_KEYS = new Set(['NO_COLOR', 'openin_any', 'openout_any', 'shell_escape']);

interface DeclaredArtifactSpec {
  readonly field: string;
  readonly sourceSuffix: string;
  readonly targetName: string;
  readonly magicPrefix?: string;
}

export interface BuildPlan {
  readonly rootPath: string;
  readonly program: string;
  readonly arguments: readonly string[];
  readonly path: string;
  readonly readOnly: readonly string[];
  readonly outputArtifacts: readonly DeclaredArtifactSpec[];
  readonly env: Readonly<Record<string, string>>;
}

interface BuildBinding {
  readonly provider: SessionKindProvider;
  readonly spec: PluginWorkspaceBuildSpec;
  readonly run: SessionKindRunner;
}
const refusal = (cause: unknown) => {
  if (!(cause instanceof executionWorkspaces.WorkspaceError))
    throw cause;
  if (cause.code === 'Denied')
    return { Ok: null } as const;
  throw new WorkspaceSubmissionError('Unavailable');
};

export function decodePlan(value: unknown): BuildPlan {
  if (!isJsonObject(value as JsonValue))
    throw new RunError('ToolRejected');
  const obj = value as Record<string, unknown>;
  if (typeof obj.rootPath !== 'string' || typeof obj.program !== 'string' || typeof obj.path !== 'string'
    || !Array.isArray(obj.arguments) || !obj.arguments.every(a => typeof a === 'string')
    || !Array.isArray(obj.readOnly) || !obj.readOnly.every(r => typeof r === 'string')
    || !Array.isArray(obj.outputArtifacts)) {
    throw new RunError('ToolRejected');
  }
  try {
    validatePath(obj.rootPath);
  } catch {
    throw new RunError('ToolRejected');
  }
  const env: Record<string, string> = {};
  if (obj.env !== undefined) {
    if (!isJsonObject(obj.env as JsonValue))
      throw new RunError('ToolRejected');
    for (const [key, rawValue] of Object.entries(obj.env as Record<string, unknown>)) {
      if (!ALLOWED_PLAN_ENV_KEYS.has(key) || typeof rawValue !== 'string' || rawValue.includes('\0')) {
        throw new RunError('ToolRejected');
      }
      if ((key === 'openin_any' || key === 'openout_any') && rawValue !== 'p' && rawValue !== 'r') {
        throw new RunError('ToolRejected');
      }
      if (key === 'shell_escape' && rawValue !== 'f' && rawValue !== '0') {
        throw new RunError('ToolRejected');
      }
      if (key === 'NO_COLOR' && !/^[A-Za-z0-9._-]{1,32}$/u.test(rawValue)) {
        throw new RunError('ToolRejected');
      }
      env[key] = rawValue;
    }
  }
  const artifacts: DeclaredArtifactSpec[] = [];
  for (const item of obj.outputArtifacts) {
    if (!isJsonObject(item as JsonValue))
      throw new RunError('ToolRejected');
    const a = item as Record<string, unknown>;
    if (typeof a.field !== 'string' || typeof a.sourceSuffix !== 'string' || typeof a.targetName !== 'string'
      || a.targetName.includes('/') || a.targetName.includes('\\') || a.targetName === '..' || a.targetName === '.') {
      throw new RunError('ToolRejected');
    }
    artifacts.push({
      field: a.field,
      sourceSuffix: a.sourceSuffix,
      targetName: a.targetName,
      ...(typeof a.magicPrefix === 'string' ? { magicPrefix: a.magicPrefix } : {}),
    });
  }
  return {
    rootPath: obj.rootPath,
    program: obj.program,
    arguments: obj.arguments as string[],
    path: obj.path,
    readOnly: obj.readOnly as string[],
    outputArtifacts: artifacts,
    env,
  };
}

export function buildPlanEnvironment(plan: Pick<BuildPlan, 'path' | 'env'>): Map<string, string> {
  const environment = new Map<string, string>([['PATH', plan.path], ['NO_COLOR', '1']]);
  for (const [key, value] of Object.entries(plan.env)) {
    environment.set(key, value);
  }
  return environment;
}

export class WorkspaceBuildTools extends ToolExecutor {
  private constructor(readonly store: AppStore, readonly record: SubmissionRecord, readonly binding: Binding, readonly workspace: Host, readonly resourceId: string, readonly contextSnapshotId: string, readonly scope: WorkspaceIdentity, readonly manifestHash: string, readonly registry: ProcessRegistry, readonly build: BuildBinding) {
    super();
  }
  static async forSubmission(store: AppStore, record: SubmissionRecord, sessions: AgentSessionService, workspace: Host): Promise<WorkspaceBuildTools | null> {
    const kind = await bindingKind(store, record.conversation_id);
    const build = kind === null ? null : store.sessionKinds()?.workspaceBuild(kind) ?? null;
    if (build === null)
      return null;
    const resourceId = requiredResourceOf(record);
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
          if (binding.turn_id !== record.turn_id || binding.context_snapshot_id !== record.context_snapshot_id || binding.resource_id !== resourceId) {
            throw new WorkspaceSubmissionError('Input', new SubmissionError('Conflict'));
          }
          try {
            await executionWorkspaces.authorize(db.raw, binding, manifest, confirmed);
            return { Ok: {
                scope: manifest.identity,
                manifestHash: binding.manifest_hash,
                binding,
              } } as const;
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
    return new WorkspaceBuildTools(store, record, result.Ok.binding, workspace, resourceId, record.context_snapshot_id, result.Ok.scope, result.Ok.manifestHash, sessions.processes(), build);
  }
  toolName(): string {
    return `${this.build.provider.pluginId}__${this.build.spec.toolName}`;
  }
  definitions(): ToolDefinition[] {
    return [{
        namespace: null,
        name: this.toolName(),
        description: this.build.spec.description,
        parameters: structuredClone(this.build.spec.parameters) as JsonValue,
      }];
  }
  override resolveName(name: string): ToolNameResolution {
    return name === this.toolName() ? ToolNameResolution.Registered : ToolNameResolution.NotFound;
  }
  validate(call: ToolCall): void {
    if (call.callId === '' || Buffer.byteLength(call.callId) > 512 || call.name !== this.toolName()) {
      throw new RunError('ToolRejected');
    }
    if (!isJsonObject(call.arguments) || Buffer.byteLength(encodeCanonicalJsonValue(call.arguments)) > MAX_ARGUMENT_BYTES) {
      throw new RunError('ToolArguments', '构建工具参数必须是不超过 64 KiB 的 JSON 对象。');
    }
  }
  async authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    this.validate(call);
    const workspace = await this.workspace.workspace(this.record);
    if (!bindingEqual(workspace.binding, this.binding)) {
      throw new RunError('ToolRejected');
    }
    return workspace.host.withOwnedLeaseMut(lease => this.runOwned(lease, structuredClone(call.arguments), signal));
  }
  private async confirmedScope() {
    try {
      return await confirmBoundWorkspace({ store: this.store }, this.binding);
    } catch (cause) {
      if (!(cause instanceof executionWorkspaces.WorkspaceError))
        throw cause;
      throw new RunError(cause.code === 'Storage' ? 'EventSink' : 'ToolRejected');
    }
  }
  private async authorizeOwned(db: Connection, lease: WorkspaceLease, scope: executionWorkspaces.ConfirmedWorkspace): Promise<void> {
    try {
      await lease.workingDirectory();
    } catch {
      throw new RunError('ToolRejected');
    }
    let saved;
    try {
      saved = await executionWorkspaces.read(db, this.record.conversation_id, this.record.request_id, scope);
    } catch (cause) {
      if (!(cause instanceof executionWorkspaces.WorkspaceError))
        throw cause;
      throw new RunError(cause.code === 'Storage' ? 'EventSink' : 'ToolRejected');
    }
    let record;
    try {
      record = await submissions.read(db, this.record.conversation_id, this.record.request_id);
    } catch {
      throw new RunError('EventSink');
    }
    if (saved === null || !bindingEqual(saved[0], this.binding)
      || !Buffer.from(WorkspaceManifestSerde.encode(saved[1])).equals(Buffer.from(WorkspaceManifestSerde.encode(lease.manifest())))
      || saved[1].identity.lease_id !== this.scope.lease_id
      || saved[1].identity.conversation_id !== this.scope.conversation_id
      || saved[1].identity.turn_id !== this.scope.turn_id
      || saved[1].identity.environment_id !== this.scope.environment_id
      || record === null || !ownedValueEqual(record, this.record)) {
      throw new RunError('ToolRejected');
    }
    try {
      await executionWorkspaces.authorize(db, this.binding, lease.manifest(), scope);
    } catch (cause) {
      if (!(cause instanceof executionWorkspaces.WorkspaceError))
        throw cause;
      throw new RunError(cause.code === 'Storage' ? 'EventSink' : 'ToolRejected');
    }
    try {
      await lease.changes();
    } catch {
      throw new RunError('ToolRejected');
    }
  }
  private async runOwned(lease: WorkspaceLease, args: JsonValue, signal?: AbortSignal): Promise<ToolOutput> {
    const scope = await this.confirmedScope();
    const db = await this.store.connection().catch(() => {
      throw new RunError('EventSink');
    });
    try {
      await this.authorizeOwned(db.raw, lease, scope);
    } finally {
      await db.close();
    }
    let work: string;
    try {
      work = await lease.workingDirectory();
    } catch {
      throw new RunError('ToolRejected');
    }
    const resultId = randomUUID();
    const outputDirectory = join(work, `.research-assistant-build-${resultId}`);
    let rawPlan: unknown;
    try {
      rawPlan = await this.build.run({
        packageKey: this.build.provider.packageKey,
        capability: this.build.spec.planOperation.capability,
        operation: this.build.spec.planOperation.name,
        payload: {
          resourceId: this.resourceId,
          arguments: args,
          outputDirectory,
        },
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (cause) {
      if (cause instanceof PluginDeclaredError) {
        return {
          content: jsonText({
            code: cause.code,
            message: cause.message,
            ...cause.details,
          }),
          is_error: true,
        };
      }
      throw new RunError('ToolUnavailable');
    }
    const plan = decodePlan(rawPlan);
    try {
      if (!(await stat(join(work, plan.rootPath))).isFile()) {
        throw new RunError('ToolRejected');
      }
    } catch {
      throw new RunError('ToolRejected');
    }
    let sandboxed;
    try {
      const canonicalProgram = await realpath(plan.program);
      const readOnlySet = new Set<string>();
      for (const candidate of plan.readOnly) {
        try {
          await access(candidate);
          readOnlySet.add(await realpath(candidate));
        } catch { }
      }
      sandboxed = await prepareOfflineSandbox({
        program: canonicalProgram,
        arguments: [...plan.arguments],
        directory: work,
        environment: buildPlanEnvironment(plan),
      }, {
        work,
        readOnly: [...readOnlySet].sort(),
        protected: await protectedPaths(this.store, work),
        allowSystemMetadata: true,
      });
    } catch {
      throw new RunError('ToolRejected');
    }
    try {
      await mkdir(outputDirectory);
    } catch {
      throw new RunError('EventSink');
    }
    let launcherEntered = false;
    let processId: string;
    try {
      let canonical: string;
      try {
        canonical = await realpath(outputDirectory);
      } catch {
        throw new RunError('EventSink');
      }
      if (canonical !== outputDirectory || dirname(canonical) !== work) {
        throw new RunError('ToolRejected');
      }
      const launchScope = await this.confirmedScope();
      const launchDb = await this.store.connection().catch(() => {
        throw new RunError('EventSink');
      });
      try {
        await this.authorizeOwned(launchDb.raw, lease, launchScope);
        try {
          processId = await this.registry.start(this.scope, async () => {
            launcherEntered = true;
            let execution;
            try {
              execution = await lease.beginExecution();
            } catch {
              throw new ProcessError('ResourceRelease');
            }
            return execution.spawn(sandboxed, {
              retainedBytes: 128 * 1024,
              executionTimeout: 150000,
              drainTimeout: 5000,
            }, null);
          });
        } catch {
          throw new RunError('EventSink');
        }
      } finally {
        await launchDb.close();
      }
    } catch (cause) {
      if (!launcherEntered)
        await this.cleanupOutput(outputDirectory, resultId);
      throw cause;
    }
    let outcome: ProcessOutcome;
    for (;;) {
      let poll;
      try {
        poll = await this.registry.poll(this.scope, processId, 60000);
      } catch {
        throw new RunError('EventSink');
      }
      if (poll.kind === 'running')
        continue;
      outcome = poll.outcome;
      break;
    }
    if (!outcome.drained || outcome.resourceError !== null) {
      await this.cleanupOutput(outputDirectory, resultId);
      throw new RunError('EventSink');
    }
    let forgotten: unknown = null;
    try {
      this.registry.forget(this.scope, processId);
    } catch (cause) {
      forgotten = cause;
    }
    let output: ToolOutput | undefined;
    let failure: unknown;
    try {
      if (forgotten !== null)
        throw new RunError('EventSink');
      const rawOutput = renderOutput(outcome.stdout, outcome.stderr);
      let diagnostics: JsonValue = [];
      try {
        const parsed = await this.build.run({
          packageKey: this.build.provider.packageKey,
          capability: this.build.spec.parseOperation.capability,
          operation: this.build.spec.parseOperation.name,
          payload: { rawOutput },
          ...(signal === undefined ? {} : { signal }),
        });
        if (Array.isArray(parsed))
          diagnostics = parsed as JsonValue;
      } catch {
        throw new RunError('ToolUnavailable');
      }
      const endScope = await this.confirmedScope();
      const endDb = await this.store.connection().catch(() => {
        throw new RunError('EventSink');
      });
      try {
        await this.authorizeOwned(endDb.raw, lease, endScope);
      } finally {
        await endDb.close();
      }
      output = await this.finishOutput(outputDirectory, plan, outcome, resultId, lease, diagnostics, rawOutput);
    } catch (cause) {
      failure = cause;
    }
    await this.cleanupOutput(outputDirectory, resultId);
    if (failure !== undefined)
      throw failure;
    return output!;
  }
  private async finishOutput(outputDirectory: string, plan: BuildPlan, outcome: ProcessOutcome, resultId: string, lease: WorkspaceLease, diagnostics: JsonValue, rawOutput: string): Promise<ToolOutput> {
    const stem = parse(plan.rootPath).name;
    if (stem === '')
      throw new RunError('ToolRejected');
    const found: Record<string, {
      byteSize: bigint;
    } | null> = {};
    const toCopy: {
      source: string;
      targetName: string;
      field: string;
    }[] = [];
    for (const spec of plan.outputArtifacts) {
      const source = join(outputDirectory, `${stem}${spec.sourceSuffix}`);
      const info = await inspectArtifact(source, spec.magicPrefix);
      found[spec.field] = info;
      if (info !== null) {
        toCopy.push({
          source,
          targetName: spec.targetName,
          field: spec.field,
        });
      }
    }
    const status = outcome.reason === 'completed'
      ? (outcome.exit?.code === 0 ? 'succeeded' : 'failed')
      : outcome.reason === 'cancelled' ? 'cancelled'
        : outcome.reason === 'deadline' ? 'timed_out' : 'io_failure';
    const identity: Record<string, string> = {
      conversationId: this.record.conversation_id,
      requestId: this.record.request_id,
      turnId: this.scope.turn_id,
      contextSnapshotId: this.contextSnapshotId,
      [this.build.spec.identityResourceKey]: this.resourceId,
      leaseId: this.scope.lease_id,
      manifestHash: this.manifestHash,
    };
    const retained = await this.persistResult(resultId, plan.rootPath, identity, outputDirectory, toCopy, found, lease);
    const createdAtUnixSeconds = unixSeconds();
    return {
      content: jsonText({
        status,
        resultId,
        compileVersion: resultId,
        identity,
        rootPath: plan.rootPath,
        exitCode: outcome.exit?.code ?? null,
        diagnostics,
        rawOutput: tail(rawOutput, OUTPUT_LIMIT),
        artifacts: found,
        retained,
        createdAtUnixSeconds,
        expiresAfterSeconds: RESULT_TTL_SECONDS,
      }),
      is_error: status !== 'succeeded',
    };
  }
  private async persistResult(resultId: string, rootPath: string, identity: Record<string, string>, outputDirectory: string, toCopy: readonly {
    source: string;
    targetName: string;
    field: string;
  }[], found: Record<string, {
    byteSize: bigint;
  } | null>, lease: WorkspaceLease): Promise<boolean> {
    if (toCopy.length === 0)
      return false;
    const parent = join(this.store.dataDirectory(), this.build.spec.artifactsRoot, this.resourceId, this.build.spec.artifactsSubdir);
    try {
      await mkdir(parent, { recursive: true });
      await cleanupExpiredResultsIn(parent);
    } catch {
      throw new RunError('EventSink');
    }
    const directory = join(parent, resultId);
    try {
      await mkdir(directory);
    } catch {
      throw new RunError('EventSink');
    }
    try {
      for (const item of toCopy) {
        await copyFile(item.source, join(directory, item.targetName));
      }
      const outputName = basename(outputDirectory);
      if (outputName === '')
        throw new RunError('EventSink');
      await persistSourceSnapshot(lease, directory, outputName);
      const flags: Record<string, JsonValue> = {};
      for (const [field, info] of Object.entries(found))
        flags[field] = info !== null;
      await writeFile(join(directory, 'metadata.json'), jsonText({
        resultId,
        rootPath,
        identity,
        createdAtUnixSeconds: unixSeconds(),
        ...flags,
        sourceSnapshot: true,
      }));
      return true;
    } catch {
      try {
        await rm(directory, { recursive: true });
      } catch { }
      throw new RunError('EventSink');
    }
  }
  private async cleanupOutput(directory: string, resultId: string): Promise<void> {
    try {
      const metadata = await lstat(directory);
      const canonical = await realpath(directory);
      if (!metadata.isDirectory() || canonical !== directory || dirname(directory) === directory) {
        throw new RunError('EventSink');
      }
      await rm(directory, { recursive: true });
    } catch {
      let diagnostic;
      try {
        diagnostic = ToolOutcomeDiagnostic.tryFromValue({
          code: 'WORKSPACE_BUILD_CLEANUP_REQUIRED',
          conversationId: this.record.conversation_id,
          requestId: this.record.request_id,
          turnId: this.record.turn_id,
          contextSnapshotId: this.record.context_snapshot_id,
          [this.build.spec.identityResourceKey]: this.resourceId,
          leaseId: this.scope.lease_id,
          resultId,
          phase: 'workspace-build-cleanup',
          safeCause: 'ephemeral_output_cleanup_unconfirmed',
        });
      } catch {
        throw new RunError('ToolOutcomeUnknown');
      }
      throw new RunError('ToolOutcomeUnknownDiagnostic', diagnostic);
    }
  }
}

async function cleanupExpiredResultsIn(parent: string): Promise<void> {
  const nowSeconds = BigInt(Math.floor(Date.now() / 1000));
  for (const name of await readdir(parent).catch(() => [] as string[])) {
    if (!UUID_RE.test(name))
      continue;
    const dir = join(parent, name);
    if (!(await stat(dir).catch(() => undefined))?.isDirectory())
      continue;
    const metaPath = join(dir, 'metadata.json');
    let expired = false;
    try {
      const raw = decodeJsonValue(await readFile(metaPath));
      const seconds = isJsonObject(raw) ? raw.createdAtUnixSeconds : undefined;
      if (typeof seconds === 'bigint' || typeof seconds === 'number') {
        const created = BigInt(seconds);
        expired = nowSeconds < created || nowSeconds - created >= RESULT_TTL_SECONDS;
      }
    } catch { }
    if (expired)
      await rm(dir, { recursive: true, force: true }).catch(() => { });
  }
}

async function inspectArtifact(filePath: string, magicPrefix?: string): Promise<{
  byteSize: bigint;
} | null> {
  let metadata;
  try {
    metadata = await lstat(filePath, { bigint: true });
  } catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') {
      return null;
    }
    throw new RunError('EventSink');
  }
  if (!metadata.isFile() || metadata.size > MAX_ARTIFACT_BYTES) {
    throw new RunError('EventSink');
  }
  if (magicPrefix !== undefined && magicPrefix.length > 0) {
    const expected = Buffer.from(magicPrefix, 'utf8');
    let file;
    try {
      file = await open(filePath, 'r');
      const header = Buffer.alloc(expected.length);
      let readTotal = 0;
      while (readTotal < header.length) {
        const { bytesRead } = await file.read(header, readTotal, header.length - readTotal, null);
        if (bytesRead === 0)
          throw new RunError('EventSink');
        readTotal += bytesRead;
      }
      if (!header.equals(expected))
        throw new RunError('EventSink');
    } catch {
      throw new RunError('EventSink');
    } finally {
      if (file)
        await file.close();
    }
  }
  return { byteSize: metadata.size };
}

async function persistSourceSnapshot(lease: WorkspaceLease, resultDir: string, excluded: string): Promise<void> {
  const source = join(resultDir, 'source');
  try {
    await mkdir(source);
    await lease.visitWorkBytes(async (file, bytes) => {
      try {
        validatePath(file.path);
      } catch {
        throw new LeaseError('Invalid');
      }
      if (file.path === excluded || file.path.startsWith(excluded + '/'))
        return;
      const target = join(source, file.path);
      try {
        await mkdir(dirname(target), { recursive: true });
      } catch {
        throw new LeaseError('Unavailable');
      }
      let present = false;
      try {
        await lstat(target);
        present = true;
      } catch { }
      if (present)
        throw new LeaseError('Conflict');
      try {
        await writeFile(target, bytes);
      } catch {
        throw new LeaseError('Unavailable');
      }
    });
  } catch {
    throw new RunError('EventSink');
  }
}

function unixSeconds(): bigint {
  const now = Date.now();
  if (now < 0)
    throw new RunError('EventSink');
  return BigInt(Math.floor(now / 1000));
}

function renderOutput(stdout: RetainedOutput, stderr: RetainedOutput): string {
  const render = (value: RetainedOutput) => Buffer.from(value.head).toString()
    + (value.omittedBytes > 0n ? `\n[${value.omittedBytes} bytes omitted]\n` : '')
    + Buffer.from(value.tail).toString();
  return `${render(stdout)}\n${render(stderr)}`;
}

function tail(value: string, maximum: number): string {
  const chars = [...value];
  return chars.length <= maximum ? value : '…' + chars.slice(chars.length - maximum).join('');
}
