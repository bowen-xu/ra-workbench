import type {FileVersion, WorkspaceIdentity} from '@research-assistant/agent-core/workspace';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {decodeJsonValue, encodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ExecutionWorkspaceRequest, ExecutionWorkspaceSnapshot, ExecutionWorkspaceSource} from '../agent/execution-workspace-capture.mts';
import {fromFiles, type RegisteredWorkspaceFile} from '../agent/execution-workspace-capture/snapshot.mts';
import {DocumentCheckpointSerde, type CheckpointRecord} from '../agent/workspace-checkpoint-contracts.mts';
import {isWorkspaceContextError} from '../agent/workspace-context.mts';
import {executeOnConnection} from '../data-interface/plugin-resources.mts';
import type {Connection} from '../storage/connection.mts';
import type {PluginDataPolicy} from '../storage/plugin-data-policy.mts';
import type {PluginData} from './declaration.mts';
import type {PluginSchemaStatus} from './migrations.mts';
import type {PluginExecutionWorkspaceSpec} from './submission-kinds.mts';

interface IndexedWorkspaceFile extends RegisteredWorkspaceFile {
  readonly fileKind: string;
  readonly modifiedAt: string;
}

const normalizeHash = (value: string): string => value.replace(/[A-Z]/gu, char => char.toLowerCase());

function resolveFileKind(spec: PluginExecutionWorkspaceSpec, relativePath: string): string {
  const name = relativePath.split('/').at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (ext !== '' && spec.fileKindByExtension !== undefined && Object.prototype.hasOwnProperty.call(spec.fileKindByExtension, ext)) {
    return spec.fileKindByExtension[ext]!;
  }
  return spec.fallbackFileKind;
}

function buildPolicy(
  plugin: PluginData,
  status: Extract<PluginSchemaStatus, {kind: 'ready'}>,
  access: 'read' | 'write',
): PluginDataPolicy {
  return {
    prefix: plugin.prefix,
    mode: 'operation',
    access,
    objects: status.objects,
    hostTriggers: [...status.hostTriggers, ...(status.hostCtes ?? [])],
    reads: plugin.reads,
    references: status.references,
    ...(status.hostFtsShadows === undefined ? {} : {hostFtsShadows: status.hostFtsShadows}),
  };
}

async function withPolicy<Value>(
  db: Connection,
  plugin: PluginData,
  policy: PluginDataPolicy,
  run: () => Promise<Value>,
): Promise<Value> {
  if (db.pluginPolicy === undefined) throw 'unavailable';
  try {
    await plugin.ensureStatements?.();
  } catch {
    throw 'unavailable';
  }
  try {
    await db.pluginPolicy(policy);
  } catch {
    throw 'unavailable';
  }
  try {
    return await run();
  } catch (cause) {
    if (isWorkspaceContextError(cause)) throw cause;
    throw 'unavailable';
  } finally {
    await db.pluginPolicy(null);
  }
}

async function runRead(
  db: Connection,
  plugin: PluginData,
  statementId: string,
  args: readonly DataValue[],
): Promise<readonly (readonly DataValue[])[]> {
  const statement = plugin.statements.get(statementId);
  if (statement === undefined) throw 'unavailable';
  const result = await executeOnConnection(
    db,
    statement,
    {id: statement.grant().id, version: statement.grant().version, arguments: args},
    'read',
    false,
  );
  if (result.kind !== 'rows') throw 'unavailable';
  return result.value.rows;
}

async function runWrite(
  db: Connection,
  plugin: PluginData,
  statementId: string,
  args: readonly DataValue[],
): Promise<bigint> {
  const statement = plugin.statements.get(statementId);
  if (statement === undefined) throw 'unavailable';
  const result = await executeOnConnection(
    db,
    statement,
    {id: statement.grant().id, version: statement.grant().version, arguments: args},
    'write',
    true,
  );
  if (result.kind !== 'affected') throw 'unavailable';
  return result.value;
}

async function readFilesInPolicy(
  db: Connection,
  plugin: PluginData,
  spec: PluginExecutionWorkspaceSpec,
  workspaceResource: string,
): Promise<readonly IndexedWorkspaceFile[]> {
  const rows = await runRead(db, plugin, spec.listFilesStatement, [{kind: 'text', value: workspaceResource}]);
  const seen = new Set<string>();
  const files: IndexedWorkspaceFile[] = [];
  for (const row of rows) {
    if (row.length !== 6) throw 'unavailable';
    const [resourceCell, pathCell, kindCell, sizeCell, shaCell, modifiedCell] = row;
    if (resourceCell?.kind !== 'text' || pathCell?.kind !== 'text' || kindCell?.kind !== 'text'
      || sizeCell?.kind !== 'integer' || shaCell?.kind !== 'text' || modifiedCell?.kind !== 'text') {
      throw 'unavailable';
    }
    if (resourceCell.value !== workspaceResource || sizeCell.value < 0n || seen.has(pathCell.value)) {
      throw 'conflict';
    }
    seen.add(pathCell.value);
    files.push({
      relativePath: pathCell.value,
      fileKind: kindCell.value,
      sizeBytes: sizeCell.value,
      sha256: shaCell.value,
      modifiedAt: modifiedCell.value,
    });
  }
  return files;
}

function decodeCheckpoint(
  spec: PluginExecutionWorkspaceSpec,
  workspaceResource: string,
  relativePath: string,
  revision: bigint,
  checkpointJson: string,
): CheckpointRecord {
  if (revision < 0n) throw 'conflict';
  let parsed: JsonValue;
  try {
    parsed = decodeJsonValue(Buffer.from(checkpointJson, 'utf8'));
  } catch {
    throw 'conflict';
  }
  if (!isJsonObject(parsed)) throw 'conflict';
  if (spec.checkpointResourceKey !== 'resourceId') {
    if (!Object.prototype.hasOwnProperty.call(parsed, spec.checkpointResourceKey)
      || Object.prototype.hasOwnProperty.call(parsed, 'resourceId')) {
      throw 'conflict';
    }
  }
  const mapped: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key === 'editorReceipt') {
      if (value === null) continue;
      if (isJsonObject(value) && value.stateVersion === null) {
        const cleanedReceipt: Record<string, JsonValue> = {};
        for (const [rKey, rVal] of Object.entries(value)) {
          if (rKey !== 'stateVersion') cleanedReceipt[rKey] = rVal;
        }
        mapped.editorReceipt = cleanedReceipt;
        continue;
      }
    }
    mapped[key === spec.checkpointResourceKey ? 'resourceId' : key] = value;
  }
  if (!Object.prototype.hasOwnProperty.call(mapped, 'saveIntent')) {
    mapped.saveIntent = null;
  }
  let bytes: Uint8Array;
  try {
    bytes = encodeJsonValue(mapped);
  } catch {
    throw 'conflict';
  }
  let checkpoint;
  try {
    checkpoint = DocumentCheckpointSerde.decode(bytes);
  } catch {
    throw 'conflict';
  }
  if (checkpoint.resourceId !== workspaceResource || checkpoint.relativePath !== relativePath) {
    throw 'conflict';
  }
  return {revision, checkpoint};
}

/** Builds a plugin-neutral ExecutionWorkspaceSource from the single ready plugin
 * whose `agent.submissionKinds` uniquely declares `executionWorkspace`. Returns
 * `undefined` when no ready plugin declares it or when multiple declarations
 * conflict. */
export function pluginExecutionWorkspaceSource(
  plugins: readonly PluginData[],
  statuses: ReadonlyMap<string, PluginSchemaStatus>,
): ExecutionWorkspaceSource | undefined {
  const candidates: {
    readonly plugin: PluginData;
    readonly status: Extract<PluginSchemaStatus, {kind: 'ready'}>;
    readonly spec: PluginExecutionWorkspaceSpec;
  }[] = [];
  for (const plugin of plugins) {
    const status = statuses.get(plugin.pluginId);
    if (status?.kind !== 'ready') continue;
    for (const kind of plugin.submissionKinds) {
      if (kind.executionWorkspace !== undefined) {
        candidates.push({plugin, status, spec: kind.executionWorkspace});
      }
    }
  }
  if (candidates.length !== 1) return undefined;
  const {plugin, status, spec} = candidates[0]!;
  const readPolicy = buildPolicy(plugin, status, 'read');
  const writePolicy = buildPolicy(plugin, status, 'write');

  return {
    async snapshot(
      db: Connection,
      root: string,
      scope: WorkspaceIdentity,
      request: ExecutionWorkspaceRequest,
    ): Promise<ExecutionWorkspaceSnapshot> {
      const files = await withPolicy(db, plugin, readPolicy, () => readFilesInPolicy(db, plugin, spec, request.resourceId));
      return fromFiles(root, scope, request, files);
    },

    async checkUnregistered(db: Connection, workspaceResource: string, path: string): Promise<void> {
      const files = await withPolicy(db, plugin, readPolicy, () => readFilesInPolicy(db, plugin, spec, workspaceResource));
      if (files.some(file => file.relativePath === path)) throw 'conflict';
    },

    async checkRegistered(db: Connection, workspaceResource: string, path: string, before: FileVersion): Promise<void> {
      const files = await withPolicy(db, plugin, readPolicy, () => readFilesInPolicy(db, plugin, spec, workspaceResource));
      const existing = files.find(file => file.relativePath === path);
      if (existing === undefined
        || normalizeHash(existing.sha256) !== normalizeHash(before.sha256)
        || existing.sizeBytes !== before.byte_size) {
        throw 'conflict';
      }
    },

    async registerCreated(db: Connection, workspaceResource: string, path: string, actual: FileVersion): Promise<void> {
      if (!db.inTransaction) throw 'unavailable';
      await withPolicy(db, plugin, writePolicy, async () => {
        const files = await readFilesInPolicy(db, plugin, spec, workspaceResource);
        if (files.some(file => file.relativePath === path)) throw 'conflict';
        await runWrite(db, plugin, spec.upsertFileStatement, [
          {kind: 'text', value: workspaceResource},
          {kind: 'text', value: path},
          {kind: 'text', value: resolveFileKind(spec, path)},
          {kind: 'integer', value: actual.byte_size},
          {kind: 'text', value: actual.sha256},
        ]);
        if (spec.touchResourceStatement !== undefined) {
          await runWrite(db, plugin, spec.touchResourceStatement, [{kind: 'text', value: workspaceResource}]);
        }
      });
    },

    async updateRegistered(
      db: Connection,
      workspaceResource: string,
      path: string,
      before: FileVersion,
      actual: FileVersion | null,
    ): Promise<void> {
      if (!db.inTransaction) throw 'unavailable';
      await withPolicy(db, plugin, writePolicy, async () => {
        const files = await readFilesInPolicy(db, plugin, spec, workspaceResource);
        const existing = files.find(file => file.relativePath === path);
        if (existing === undefined
          || normalizeHash(existing.sha256) !== normalizeHash(before.sha256)
          || existing.sizeBytes !== before.byte_size) {
          throw 'conflict';
        }
        if (actual === null) {
          const affected = await runWrite(db, plugin, spec.deleteFileStatement, [
            {kind: 'text', value: workspaceResource},
            {kind: 'text', value: path},
          ]);
          if (affected !== 1n) throw 'conflict';
        } else {
          await runWrite(db, plugin, spec.upsertFileStatement, [
            {kind: 'text', value: workspaceResource},
            {kind: 'text', value: path},
            {kind: 'text', value: existing.fileKind !== '' ? existing.fileKind : resolveFileKind(spec, path)},
            {kind: 'integer', value: actual.byte_size},
            {kind: 'text', value: actual.sha256},
          ]);
        }
        if (spec.touchResourceStatement !== undefined) {
          await runWrite(db, plugin, spec.touchResourceStatement, [{kind: 'text', value: workspaceResource}]);
        }
      });
    },

    async readCheckpoint(db: Connection, workspaceResource: string, path: string): Promise<CheckpointRecord | null> {
      const rows = await withPolicy(db, plugin, readPolicy, () =>
        runRead(db, plugin, spec.readCheckpointStatement, [
          {kind: 'text', value: workspaceResource},
          {kind: 'text', value: path},
        ]),
      );
      if (rows.length === 0) return null;
      if (rows.length !== 1) throw 'conflict';
      const row = rows[0]!;
      if (row.length !== 2) throw 'unavailable';
      const [revisionCell, jsonCell] = row;
      if (revisionCell?.kind !== 'integer' || jsonCell?.kind !== 'text') throw 'unavailable';
      return decodeCheckpoint(spec, workspaceResource, path, revisionCell.value, jsonCell.value);
    },
  };
}
