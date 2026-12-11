// Derived types from OpenAI Codex e363b08c9175ac1cbe5893615dd2cb9ddf95043b.
// Copyright 2025 OpenAI. Apache-2.0; see third-party/codex/{LICENSE,NOTICE}.
// Port of original agent-core/src/text_patch/parser.rs at Workbench c54f796.
export const BEGIN_PATCH_MARKER = '*** Begin Patch';
export const END_PATCH_MARKER = '*** End Patch';
export const ADD_FILE_MARKER = '*** Add File: ';
export const DELETE_FILE_MARKER = '*** Delete File: ';
export const UPDATE_FILE_MARKER = '*** Update File: ';
export const MOVE_TO_MARKER = '*** Move to: ';
export const EOF_MARKER = '*** End of File';
export const CHANGE_CONTEXT_MARKER = '@@ ';
export const EMPTY_CHANGE_CONTEXT_MARKER = '@@';

export class ParseError extends Error {
  readonly kind: 'InvalidPatchError' | 'InvalidHunkError';
  readonly lineNumber: bigint | null;
  readonly detail: string;
  constructor(kind: 'InvalidPatchError' | 'InvalidHunkError', message: string, lineNumber: bigint | null = null) {
    super(kind === 'InvalidPatchError' ? `invalid patch: ${message}` : `invalid hunk at line ${lineNumber}, ${message}`);
    this.name = 'ParseError';
    this.kind = kind;
    this.detail = message;
    this.lineNumber = lineNumber;
  }
}

export interface UpdateFileChunk {
  changeContext: string | null;
  oldLines: string[];
  newLines: string[];
  isEndOfFile: boolean;
}
export type Hunk = {
  kind: 'addFile';
  path: string;
  contents: string;
} | {
  kind: 'deleteFile';
  path: string;
} | {
  kind: 'updateFile';
  path: string;
  movePath: string | null;
  chunks: UpdateFileChunk[];
};
