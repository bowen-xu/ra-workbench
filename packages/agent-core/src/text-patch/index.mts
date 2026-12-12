// Original file-oriented patch entry, Workbench c54f796 text_patch/mod.rs.
import { address } from '@research-assistant/agent-api/text-patch';
import { utf8Length, rustTrim } from '../primitives.mts';
import { validatePath } from '../workspace.mts';
import { ParseError, type Hunk } from './parser.mts';
import { StreamingPatchParser } from './streaming-parser.mts';

export { address };
export * as backend from './backend.mts';
export { PatchConflict, replaceChunks, replaceWithEdits, type TextEdit, TextEditSerde } from './matching.mts';
export { ParseError, type Hunk, type UpdateFileChunk } from './parser.mts';
export { MAX_PATCH_BYTES, MAX_PATCH_FILES } from './index.wire.mts';
import { MAX_PATCH_BYTES, MAX_PATCH_FILES } from './index.wire.mts';

export function parse(patch: string): Hunk[] {
  if (utf8Length(patch) > BigInt(MAX_PATCH_BYTES)) {
    throw new ParseError('InvalidPatchError', 'patch exceeds 1 MiB');
  }
  if (patch.includes('\0')) {
    throw new ParseError('InvalidPatchError', 'patch text cannot contain NUL');
  }
  const parser = new StreamingPatchParser();
  parser.pushDelta(rustTrim(patch));
  const hunks = parser.finish();
  if (parser.environmentId() !== null || hunks.length === 0 || hunks.length > MAX_PATCH_FILES) {
    throw new ParseError('InvalidPatchError', 'use 1–128 targets and existing source addresses, without environment headers');
  }
  const paths = new Set<string>();
  const canonicalPath = (raw: string): string => {
    let key: string;
    if (raw.startsWith('source://')) {
      try {
        key = address.format(address.parse(raw));
      } catch (error) {
        throw new ParseError('InvalidPatchError', error instanceof Error ? error.message : String(error));
      }
    } else {
      try {
        validatePath(raw);
      } catch {
        throw new ParseError('InvalidPatchError', 'invalid path');
      }
      key = raw;
    }
    if (paths.has(key)) {
      throw new ParseError('InvalidPatchError', 'duplicate or overlapping target paths');
    }
    paths.add(key);
    return key;
  };
  for (const hunk of hunks) {
    hunk.path = canonicalPath(hunk.path);
    if (hunk.kind === 'updateFile' && hunk.movePath !== null) {
      hunk.movePath = canonicalPath(hunk.movePath);
    }
  }
  return hunks;
}
