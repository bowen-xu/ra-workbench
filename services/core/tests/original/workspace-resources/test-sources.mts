// Test-only workspace resource source fixture.
// AppStore.forTestDatabase loads this file lazily; production has no fixture dependency.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {readTextFile} from '../../../src/scoped-text-files/legacy.mts';
interface FileKindPolicyV1 {
  readonly formatVersion: number;
  readonly kinds: Readonly<Record<string, string>>;
  readonly textKinds: readonly string[];
  readonly fallbackKind: string;
}
function fileKindPolicyIsTextPath(policyValue: FileKindPolicyV1, relativePath: string): boolean {
  const name = relativePath.split('/').at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const kind = policyValue.kinds[ext] ?? policyValue.fallbackKind;
  return policyValue.textKinds.includes(kind);
}
import type {ContextText} from '@research-assistant/agent-core/submission';
import type {WorkspaceContextRequest,WorkspaceContextSource} from '../../../src/agent/workspace-context.mts';
import type {FileVersion,WorkspaceIdentity} from '@research-assistant/agent-core/workspace';
import type {ExecutionWorkspaceRequest,ExecutionWorkspaceSnapshot,ExecutionWorkspaceSource} from '../../../src/agent/execution-workspace-capture.mts';
import {fromFiles} from '../../../src/agent/execution-workspace-capture/snapshot.mts';
import {sourceDirectory,type WorkspaceResourceFile,type WorkspaceResourceSource} from '../../../src/agent/workspace-resources.mts';
import {allArrays} from '../../../src/storage/positional-sql.mts';
import type {Connection} from '../../../src/storage/connection.mts';
const fixture = (name: string) => new URL('../resources/context-resources-v1/project_role/' + name, import.meta.url);
let policy: FileKindPolicyV1 | undefined;
function fileKinds(): FileKindPolicyV1 {
  return policy ??= JSON.parse(readFileSync(fixture('project-file-kinds.v1.json'), 'utf8')) as FileKindPolicyV1;
}
export function source(): WorkspaceResourceSource {
  return {sourceDirectory, isTextPath: path => fileKindPolicyIsTextPath(fileKinds(), path), listHostFiles, listTextPaths};
}

/** Static Core-owned context source used by the original test fixture. */
export function contextSource(): WorkspaceContextSource {
  return {selected: (connection, root, request) => readSelected(connection, root, request),
    currentFile: async (connection, root, workspaceResource, path) => readSelected(connection, root, {
      resourceId: workspaceResource,
      files: [{relativePath: path, expectedDiskSha256: await registeredHash(connection, workspaceResource, path), buffer: null, selection: null}],
    })};
}

/** Static workspace source paired with the test context source. */
export function workspaceSource(): ExecutionWorkspaceSource {
  return {snapshot: async (connection, root, scope, request) => {
      const files = await registeredFiles(connection, request.resourceId);
      return fromFiles(root, scope, request, files);
    },
    checkUnregistered: async (connection, workspaceResource, path) => {
      if (await registeredRow(connection, workspaceResource, path) !== undefined) throw 'conflict';
    },
    checkRegistered: async (connection, workspaceResource, path, before) => {
      const row = await registeredRow(connection, workspaceResource, path);
      if (row === undefined || row.sha256 !== before.sha256 || BigInt(row.byte_size) !== before.byte_size) throw 'conflict';
    },
    registerCreated: async (connection, workspaceResource, path, actual) => {
      await ensureSampleWorkspaceFiles(connection);
      await connection.run('insert into sample_workspace_files(workspace_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,?2,?3,?4,?5,\'now\')', [workspaceResource, path, fileKindPolicyIsTextPath(fileKinds(), path) ? 'tex' : 'other', actual.byte_size, actual.sha256]);
    },
    updateRegistered: async (connection, workspaceResource, path, before, actual) => {
      await ensureSampleWorkspaceFiles(connection);
      const row = await registeredRow(connection, workspaceResource, path);
      if (row === undefined || row.sha256 !== before.sha256 || row.byte_size !== before.byte_size) throw 'conflict';
      if (actual === null) await connection.run('delete from sample_workspace_files where workspace_id=?1 and relative_path=?2', [workspaceResource, path]);
      else await connection.run('update sample_workspace_files set byte_size=?3,sha256=?4,modified_at=\'now\' where workspace_id=?1 and relative_path=?2', [workspaceResource, path, actual.byte_size, actual.sha256]);
    },
    readCheckpoint: async () => null};
}

async function readSelected(connection: Connection, root: string, request: WorkspaceContextRequest): Promise<readonly ContextText[]> {
  const output: ContextText[] = [];
  for (const file of request.files) {
    if (!fileKindPolicyIsTextPath(fileKinds(), file.relativePath)) throw 'invalidInput';
    const registered = await registeredHash(connection, request.resourceId, file.relativePath);
    if (registered !== file.expectedDiskSha256) throw 'conflict';
    let disk: string, diskHash: string;
    try {[disk, diskHash] = await readTextFile(root, request.resourceId, file.relativePath);} catch {throw 'unavailable';}
    if (diskHash !== file.expectedDiskSha256) throw 'conflict';
    const bufferRevision = file.buffer?.revision ?? null;
    const base = file.buffer?.text ?? disk;
    const hash = createHash('sha256').update(base).digest('hex');
    let text = base;
    const selection = file.selection;
    if (selection !== null) {
      const start = Number(selection.startUtf16), end = Number(selection.endUtf16);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > base.length) throw 'invalidInput';
      text = base.slice(start, end);
    }
    output.push({sourceId: 'workspace:' + createHash('sha256').update(`${request.resourceId}/${file.relativePath}`).digest('hex'),
      kind: 'workspace', resourceId: file.relativePath, revision: 'sha256:' + hash,
      anchor: JSON.stringify({workspaceId: request.resourceId, diskSha256: diskHash, bufferRevision, startUtf16: selection === null ? null : Number(selection.startUtf16), endUtf16: selection === null ? null : Number(selection.endUtf16)}), text});
  }
  return output;
}

export async function ensureSampleWorkspaceFiles(connection: Connection): Promise<void> {
  await connection.exec('create table if not exists sample_workspace_files(workspace_id text not null, relative_path text not null, file_kind text not null, byte_size integer not null, sha256 text not null, modified_at text not null, primary key(workspace_id, relative_path))');
}

async function registeredHash(connection: Connection, workspaceResource: string, path: string): Promise<string> {
  try {
    const row = await connection.get('select sha256 from sample_workspace_files where workspace_id=?1 and relative_path=?2 and file_kind in (\'tex\',\'bib\',\'style\')', [workspaceResource, path]);
    if (typeof row?.sha256 !== 'string') throw new Error('missing');
    return row.sha256;
  } catch {throw 'unavailable';}
}

type RegisteredFile = {readonly relative_path: string; readonly kind: string; readonly byte_size: bigint; readonly sha256: string; readonly modified_at: string};
async function registeredFiles(connection: Connection, workspaceResource: string): Promise<readonly {workspaceId: string; relativePath: string; kind: string; sizeBytes: bigint; sha256: string; modifiedAt: string}[]> {
  const rows = await connection.all('select relative_path,file_kind as kind,byte_size,sha256,modified_at from sample_workspace_files where workspace_id=?1 order by relative_path', [workspaceResource]) as readonly RegisteredFile[];
  return rows.map(row => ({workspaceId: workspaceResource, relativePath: row.relative_path, kind: row.kind, sizeBytes: BigInt(row.byte_size), sha256: row.sha256, modifiedAt: row.modified_at}));
}
async function registeredRow(connection: Connection, workspaceResource: string, path: string): Promise<RegisteredFile | undefined> {
  return await connection.get('select relative_path,file_kind as kind,byte_size,sha256,modified_at from sample_workspace_files where workspace_id=?1 and relative_path=?2', [workspaceResource, path]) as RegisteredFile | undefined;
}
async function listHostFiles(connection: Connection, workspaceResource: string): Promise<readonly WorkspaceResourceFile[]> {
  try {
    const statement = await connection.prepare(readFileSync(fixture('project-files.v1.sql'), 'utf8'));
    try {
      const rows = await allArrays(statement,[workspaceResource]);
      return rows.map(row => {
        const relativePath = row[1], kind = row[2], sha256 = row[4];
        if (typeof relativePath !== 'string' || typeof kind !== 'string' || typeof sha256 !== 'string') throw 'unavailable';
        return {relativePath, kind, sha256};
      });
    } finally {await statement.finalize();}
  } catch {throw 'unavailable';}
}
async function listTextPaths(connection: Connection, workspaceResource: string): Promise<readonly string[]> {
  try {
    const statement = await connection.prepare(readFileSync(fixture('project-context-text-paths.v1.sql'), 'utf8'));
    try {
      const rows = await allArrays(statement,[workspaceResource]);
      return rows.map(row => {const path = row[0]; if (typeof path !== 'string') throw 'unavailable'; return path;});
    } finally {await statement.finalize();}
  } catch {throw 'unavailable';}
}
