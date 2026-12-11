// Port of agent-core/src/workspace.rs at Workbench c54f796.
// Adapted from OpenAI Codex git-utils baseline at e363b08c9175ac1cbe5893615dd2cb9ddf95043b.
// Copyright 2025 OpenAI, Apache-2.0. See third-party/codex/{LICENSE,NOTICE}.
import { WorkspaceError, validatePath } from '@research-assistant/agent-api/workspace';
import { compareRustStrings as lexical, isNilUuid, validIdentity } from './primitives.mts';

export { WorkspaceError, validatePath, isRecoveryFileName } from '@research-assistant/agent-api/workspace';
export { WorkspaceIdentitySerde, FileVersionSerde, EditorVersionSerde, SourceVersionSerde, WorkspaceFileSerde, BaselineFileSerde, WorkspaceManifestSerde, FileChangeKindSerde, FileChangeSerde } from './workspace.wire.mts';
export const MAX_FILES = 10000;
export const MAX_FILE_BYTES = 256n * 1024n * 1024n;
export const MAX_WORKSPACE_BYTES = 512n * 1024n * 1024n;

export interface WorkspaceIdentity {
  readonly lease_id: string;
  readonly conversation_id: string;
  readonly turn_id: string;
  readonly environment_id: string;
}

export interface FileVersion {
  readonly sha256: string;
  readonly byte_size: bigint;
  readonly executable: boolean;
}

export interface EditorVersion {
  readonly session_id: string;
  readonly revision: string;
}

export interface SourceVersion {
  readonly resource_id: string;
  readonly revision: string;
  readonly editor: EditorVersion | null;
}

export interface WorkspaceFile {
  readonly path: string;
  readonly version: FileVersion;
}

export interface BaselineFile {
  readonly file: WorkspaceFile;
  readonly source: SourceVersion;
}

export interface WorkspaceManifest {
  readonly schema_version: number;
  readonly identity: WorkspaceIdentity;
  readonly files: readonly BaselineFile[];
}
export type FileChangeKind = 'added' | 'modified' | 'deleted';

export interface FileChange {
  readonly kind: FileChangeKind;
  readonly path: string;
  readonly before: FileVersion | null;
  readonly after: FileVersion | null;
  readonly source: SourceVersion | null;
}

export function validateSourceVersion(source: SourceVersion): void {
  if (!validIdentity(source.resource_id) || !validIdentity(source.revision)
    || source.editor !== null && (isNilUuid(source.editor.session_id) || isNilUuid(source.editor.revision))) {
    throw new WorkspaceError('Invalid');
  }
}

export function validateManifest(manifest: WorkspaceManifest): void {
  const identity = manifest.identity;
  if (manifest.schema_version !== 1 || isNilUuid(identity.lease_id) || isNilUuid(identity.conversation_id)
    || isNilUuid(identity.turn_id) || !validIdentity(identity.environment_id)) {
    throw new WorkspaceError('Invalid');
  }
  validateFiles(manifest.files.map(entry => entry.file));
  for (const entry of manifest.files)
    validateSourceVersion(entry.source);
}

export function validateFiles(files: Iterable<WorkspaceFile>): void {
  const paths = new Set<string>();
  let total = 0n;
  for (const file of files) {
    validatePath(file.path);
    if (file.version.sha256.length !== 64 || /[^0-9a-f]/u.test(file.version.sha256) || paths.has(file.path)) {
      throw new WorkspaceError('Invalid');
    }
    paths.add(file.path);
    total += file.version.byte_size;
    if (total > 0xffffffffffffffffn || paths.size > MAX_FILES || file.version.byte_size > MAX_FILE_BYTES
      || total > MAX_WORKSPACE_BYTES) {
      throw new WorkspaceError('Budget');
    }
  }
  for (const entry of paths) {
    for (let offset = entry.indexOf('/'); offset >= 0; offset = entry.indexOf('/', offset + 1)) {
      if (paths.has(entry.slice(0, offset)))
        throw new WorkspaceError('Invalid');
    }
  }
}

function sameVersion(left: FileVersion, right: FileVersion): boolean {
  return left.sha256 === right.sha256 && left.byte_size === right.byte_size && left.executable === right.executable;
}

export function compare(manifest: WorkspaceManifest, current: readonly WorkspaceFile[]): FileChange[] {
  validateManifest(manifest);
  validateFiles(current);
  const head = new Map(manifest.files.map(entry => [entry.file.path, entry]));
  const now = new Map(current.map(entry => [entry.path, entry]));
  const changes: FileChange[] = [];
  for (const name of [...head.keys()].sort(lexical)) {
    const before = head.get(name);
    if (before === undefined)
      continue;
    const after = now.get(name);
    if (after === undefined) {
      changes.push({
        kind: 'deleted',
        path: name,
        before: structuredClone(before.file.version),
        after: null,
        source: structuredClone(before.source),
      });
    } else if (!sameVersion(before.file.version, after.version)) {
      changes.push({
        kind: 'modified',
        path: name,
        before: structuredClone(before.file.version),
        after: structuredClone(after.version),
        source: structuredClone(before.source),
      });
    }
  }
  for (const name of [...now.keys()].sort(lexical)) {
    const after = now.get(name);
    if (!head.has(name) && after !== undefined) {
      changes.push({
        kind: 'added',
        path: name,
        before: null,
        after: structuredClone(after.version),
        source: null,
      });
    }
  }
  return changes.sort((left, right) => lexical(left.path, right.path));
}
/** Missing authoritative source/editor observations never authorize a disk fallback. */
export function checkSource(change: FileChange, current: SourceVersion | null): void {
  if (change.kind === 'added' && change.source === null && current === null) {
    return;
  }
  const expected = change.source;
  if ((change.kind === 'modified' || change.kind === 'deleted') && expected !== null && current !== null
    && expected.resource_id === current.resource_id && expected.revision === current.revision
    && (expected.editor === null && current.editor === null || expected.editor !== null && current.editor !== null
      && expected.editor.session_id === current.editor.session_id && expected.editor.revision === current.editor.revision)) {
    return;
  }
  throw new WorkspaceError('Conflict');
}
