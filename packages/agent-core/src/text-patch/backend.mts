// Original text storage ports, Workbench c54f796 text_patch/backend.rs.
// Mapping, approvals and durability remain owned by the host adapter.
import type {Hunk} from './parser.mts';
import {replaceWithEdits} from './matching.mts';
import type {TargetResult, TextChange, TextSnapshot} from './backend.wire.mts';
export type {TargetResult, TargetStatus, TextChange, TextSnapshot} from './backend.wire.mts';
export {TargetResultSerde, TargetStatusSerde, TextChangeSerde, TextSnapshotSerde} from './backend.wire.mts';
export type BackendFuture<T> = Promise<T>;
export interface TextBackend {
  read(path: string, saved: boolean, remember: boolean): BackendFuture<TextSnapshot>;
  preflight(changes: readonly TextChange[]): BackendFuture<void>;
  commit(requestId: string, changes: TextChange[]): BackendFuture<TargetResult[]>;
  query(requestId: string): BackendFuture<TargetResult[] | null>;
}
export function prepare(hunk: Hunk, snapshot: TextSnapshot | null): TextChange {
  if (hunk.kind === 'addFile') {
    if (snapshot !== null) throw new Error('target already exists');
    return {path: hunk.path, destination: null, before: snapshot, after: hunk.contents, edits: []};
  }
  if (hunk.kind === 'deleteFile') {
    if (snapshot === null) throw new Error('target does not exist');
    return {path: hunk.path, destination: null, before: snapshot, after: null, edits: []};
  }
  if (snapshot === null) throw new Error('target does not exist');
  const [after, edits] = replaceWithEdits(snapshot.text, hunk.chunks);
  return {path: hunk.path, destination: hunk.movePath, before: snapshot, after, edits};
}
