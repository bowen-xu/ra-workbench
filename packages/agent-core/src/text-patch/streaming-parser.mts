// Derived from OpenAI Codex e363b08c9175ac1cbe5893615dd2cb9ddf95043b.
// Copyright 2025 OpenAI. Apache-2.0; see third-party/codex/{LICENSE,NOTICE}.
// Original adaptation: portable virtual paths, no environment selection or platform IO.
// Port of original agent-core/src/text_patch/streaming_parser.rs, Workbench c54f796.
import { rustTrim } from '../primitives.mts';
import { ADD_FILE_MARKER, BEGIN_PATCH_MARKER, CHANGE_CONTEXT_MARKER, DELETE_FILE_MARKER, EMPTY_CHANGE_CONTEXT_MARKER, END_PATCH_MARKER, EOF_MARKER, MOVE_TO_MARKER, ParseError, UPDATE_FILE_MARKER, type Hunk, type UpdateFileChunk } from './parser.mts';

const ENVIRONMENT_ID_MARKER = '*** Environment ID:';
type Mode = 'notStarted' | 'startedPatch' | 'addFile' | 'deleteFile' | 'endedPatch' | {
  updateFile: bigint;
};

function emptyChunk(changeContext: string | null = null): UpdateFileChunk {
  return {
    changeContext,
    oldLines: [],
    newLines: [],
    isEndOfFile: false,
  };
}

function trimEnd(value: string): string {
  return value.replace(/\p{White_Space}+$/u, '');
}

export class StreamingPatchParser {
  #lineBuffer = '';
  #mode: Mode = 'notStarted';
  #hunks: Hunk[] = [];
  #environmentId: string | null = null;
  #lineNumber = 0n;
  environmentId(): string | null {
    return this.#environmentId;
  }
  clone(): StreamingPatchParser {
    const result = new StreamingPatchParser();
    result.#lineBuffer = this.#lineBuffer;
    result.#mode = structuredClone(this.#mode);
    result.#hunks = structuredClone(this.#hunks);
    result.#environmentId = this.#environmentId;
    result.#lineNumber = this.#lineNumber;
    return result;
  }
  #invalidHunk(message: string, lineNumber = this.#lineNumber): never {
    throw new ParseError('InvalidHunkError', message, lineNumber);
  }
  #ensureUpdateHunkNotEmpty(line: string): void {
    const hunk = this.#hunks.at(-1);
    if (hunk?.kind !== 'updateFile')
      return;
    if (hunk.chunks.length === 0 && typeof this.#mode === 'object') {
      this.#invalidHunk(`Update file hunk for path '${hunk.path}' is empty`, this.#mode.updateFile);
    }
    const chunk = hunk.chunks.at(-1);
    if (chunk !== undefined && chunk.oldLines.length === 0 && chunk.newLines.length === 0) {
      if (line === END_PATCH_MARKER) {
        this.#invalidHunk('Update hunk does not contain any lines');
      }
      this.#unexpected(line);
    }
  }
  #unexpected(line: string): never {
    return this.#invalidHunk(`Unexpected line found in update hunk: '${line}'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)`);
  }
  #handleHeaders(trimmed: string): boolean {
    if (this.#mode === 'startedPatch' && trimmed.startsWith(ENVIRONMENT_ID_MARKER)) {
      if (this.#environmentId !== null) {
        throw new ParseError('InvalidPatchError', 'apply_patch environment_id cannot be specified more than once');
      }
      const environmentId = rustTrim(trimmed.slice(ENVIRONMENT_ID_MARKER.length));
      if (environmentId === '') {
        throw new ParseError('InvalidPatchError', 'apply_patch environment_id cannot be empty');
      }
      this.#environmentId = environmentId;
      return true;
    }
    if (trimmed === END_PATCH_MARKER) {
      this.#ensureUpdateHunkNotEmpty(trimmed);
      this.#mode = 'endedPatch';
      return true;
    }
    if (trimmed.startsWith(ADD_FILE_MARKER)) {
      this.#ensureUpdateHunkNotEmpty(trimmed);
      this.#hunks.push({
        kind: 'addFile',
        path: trimmed.slice(ADD_FILE_MARKER.length),
        contents: '',
      });
      this.#mode = 'addFile';
      return true;
    }
    if (trimmed.startsWith(DELETE_FILE_MARKER)) {
      this.#ensureUpdateHunkNotEmpty(trimmed);
      this.#hunks.push({ kind: 'deleteFile', path: trimmed.slice(DELETE_FILE_MARKER.length) });
      this.#mode = 'deleteFile';
      return true;
    }
    if (trimmed.startsWith(UPDATE_FILE_MARKER)) {
      this.#ensureUpdateHunkNotEmpty(trimmed);
      this.#hunks.push({
        kind: 'updateFile',
        path: trimmed.slice(UPDATE_FILE_MARKER.length),
        movePath: null,
        chunks: [],
      });
      this.#mode = { updateFile: this.#lineNumber };
      return true;
    }
    return false;
  }
  pushDelta(delta: string): Hunk[] {
    for (const character of delta) {
      if (character === '\n') {
        let line = this.#lineBuffer;
        this.#lineBuffer = '';
        if (line.endsWith('\r'))
          line = line.slice(0, -1);
        this.#lineNumber++;
        this.#processLine(line);
      } else {
        this.#lineBuffer += character;
      }
    }
    return structuredClone(this.#hunks);
  }
  finish(): Hunk[] {
    if (this.#lineBuffer !== '') {
      const line = this.#lineBuffer;
      this.#lineBuffer = '';
      this.#lineNumber++;
      this.#processLine(line);
    }
    if (this.#mode !== 'endedPatch') {
      throw new ParseError('InvalidPatchError', "The last line of the patch must be '*** End Patch'");
    }
    return structuredClone(this.#hunks);
  }
  #invalidHeader(trimmed: string): never {
    return this.#invalidHunk(`'${trimmed}' is not a valid hunk header. Valid hunk headers: '*** Add File: {path}', '*** Delete File: {path}', '*** Update File: {path}'`);
  }
  #processLine(line: string): void {
    const trimmed = rustTrim(line);
    if (this.#mode === 'notStarted') {
      if (trimmed === BEGIN_PATCH_MARKER) {
        this.#mode = 'startedPatch';
        return;
      }
      throw new ParseError('InvalidPatchError', "The first line of the patch must be '*** Begin Patch'");
    }
    if (this.#mode === 'startedPatch') {
      if (this.#handleHeaders(trimmed))
        return;
      this.#invalidHeader(trimmed);
    }
    if (this.#mode === 'addFile') {
      if (this.#handleHeaders(trimmed))
        return;
      const hunk = this.#hunks.at(-1);
      if (line.startsWith('+') && hunk?.kind === 'addFile') {
        hunk.contents += `${line.slice(1)}\n`;
        return;
      }
      this.#invalidHeader(trimmed);
    }
    if (this.#mode === 'deleteFile') {
      if (this.#handleHeaders(trimmed))
        return;
      this.#invalidHeader(trimmed);
    }
    if (typeof this.#mode === 'object') {
      const hunkLineNumber = this.#mode.updateFile, updateLine = trimEnd(line);
      if (this.#handleHeaders(updateLine))
        return;
      const hunk = this.#hunks.at(-1);
      if (hunk?.kind === 'updateFile') {
        const chunks = hunk.chunks;
        if (chunks.at(-1)?.isEndOfFile === true) {
          if (updateLine === '')
            return;
          if (updateLine !== EMPTY_CHANGE_CONTEXT_MARKER && !updateLine.startsWith(CHANGE_CONTEXT_MARKER)) {
            this.#invalidHunk(`Expected update hunk to start with a @@ context marker, got: '${line}'`);
          }
        }
        if (chunks.length === 0 && hunk.movePath === null && updateLine.startsWith(MOVE_TO_MARKER)) {
          hunk.movePath = updateLine.slice(MOVE_TO_MARKER.length);
          this.#mode = { updateFile: hunkLineNumber };
          return;
        }
        const last = chunks.at(-1);
        if ((updateLine === EMPTY_CHANGE_CONTEXT_MARKER || updateLine.startsWith(CHANGE_CONTEXT_MARKER))
          && last !== undefined && last.changeContext === null && last.oldLines.length === 0 && last.newLines.length === 0) {
          this.#unexpected(line);
        }
        if (updateLine === EMPTY_CHANGE_CONTEXT_MARKER) {
          chunks.push(emptyChunk());
          this.#mode = { updateFile: hunkLineNumber };
          return;
        }
        if (line.startsWith(CHANGE_CONTEXT_MARKER)) {
          chunks.push(emptyChunk(line.slice(CHANGE_CONTEXT_MARKER.length)));
          this.#mode = { updateFile: hunkLineNumber };
          return;
        }
        if (updateLine === EOF_MARKER) {
          if (last !== undefined && last.oldLines.length === 0 && last.newLines.length === 0) {
            this.#invalidHunk('Update hunk does not contain any lines');
          }
          if (last !== undefined)
            last.isEndOfFile = true;
          this.#mode = { updateFile: hunkLineNumber };
          return;
        }
        if (line === '' || line.startsWith(' ') || line.startsWith('+') || line.startsWith('-')) {
          if (chunks.length === 0)
            chunks.push(emptyChunk());
          const chunk = chunks.at(-1);
          if (chunk !== undefined) {
            if (line === '') {
              chunk.oldLines.push('');
              chunk.newLines.push('');
            } else if (line.startsWith(' ')) {
              chunk.oldLines.push(line.slice(1));
              chunk.newLines.push(line.slice(1));
            } else if (line.startsWith('+')) {
              chunk.newLines.push(line.slice(1));
            } else {
              chunk.oldLines.push(line.slice(1));
            }
          }
          this.#mode = { updateFile: hunkLineNumber };
          return;
        }
        if (last !== undefined && (last.oldLines.length !== 0 || last.newLines.length !== 0)) {
          this.#invalidHunk(`Expected update hunk to start with a @@ context marker, got: '${line}'`);
        }
      }
      this.#unexpected(line);
    }
    if (trimmed !== '') {
      throw new ParseError('InvalidPatchError', "The last line of the patch must be '*** End Patch'");
    }
  }
}
