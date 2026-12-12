// Port of agent-core/src/instructions.rs at Workbench c54f796.
// Adapted from OpenAI Codex core/src/agents_md.rs at e363b08c9175ac1cbe5893615dd2cb9ddf95043b.
// Copyright 2025 OpenAI, Apache-2.0. See third-party/codex/{LICENSE,NOTICE}.
import type { InstructionDisposition, InstructionFragment } from './instructions.wire.mts';

export type { InstructionDisposition, InstructionFragment } from './instructions.wire.mts';
export { InstructionDispositionSerde, InstructionFragmentSerde } from './instructions.wire.mts';
import { hasControl, rustTrim, utf8Length, utf8Prefix } from './primitives.mts';

export class InstructionError extends Error {
  readonly code: 'InvalidFilename' | 'InvalidSource';
  constructor(code: InstructionError['code']) {
    super(code === 'InvalidFilename' ? 'invalid instruction filename' : 'instruction source lacks provenance');
    this.name = 'InstructionError';
    this.code = code;
  }
}
/** Original first-existing-file order; these values grant no filesystem access. */
export function candidateFilenames(fallbacks: readonly string[]): string[] {
  const names = ['AGENTS.override.md', 'AGENTS.md'];
  for (const candidate of fallbacks) {
    if (candidate === '')
      continue;
    if (candidate === '.' || candidate === '..' || /[/\\:]/u.test(candidate) || hasControl(candidate)) {
      throw new InstructionError('InvalidFilename');
    }
    if (!names.includes(candidate))
      names.push(candidate);
  }
  return names;
}

export interface InstructionDocument {
  readonly environment_id: string;
  readonly scope_id: string;
  readonly source_id: string;
  readonly revision: string;
  readonly text: string;
}
/** Preserve provenance and reserve unusable trailing UTF-8 bytes for the earlier source. */
export function assembleInstructions(documents: readonly InstructionDocument[], maxBytes: bigint): InstructionFragment[] {
  let remaining = maxBytes;
  const fragments: InstructionFragment[] = [];
  for (const document of documents) {
    if ([document.environment_id, document.scope_id, document.source_id, document.revision]
      .some(value => rustTrim(value) === '')) {
      throw new InstructionError('InvalidSource');
    }
    const original_bytes = utf8Length(document.text);
    let text: string;
    let disposition: InstructionDisposition;
    if (rustTrim(document.text) === '') {
      text = '';
      disposition = 'empty';
    } else if (remaining === 0n) {
      text = '';
      disposition = 'budgetExcluded';
    } else {
      text = utf8Prefix(document.text, original_bytes < remaining ? original_bytes : remaining);
      disposition = utf8Length(text) === original_bytes ? 'included' : 'truncated';
      remaining = remaining > original_bytes ? remaining - original_bytes : 0n;
    }
    fragments.push({
      environmentId: document.environment_id,
      scopeId: document.scope_id,
      sourceId: document.source_id,
      revision: document.revision,
      originalBytes: original_bytes,
      text,
      disposition,
    });
  }
  return fragments;
}
