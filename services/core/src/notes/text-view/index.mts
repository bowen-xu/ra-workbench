/** Versioned authoring projection; NoteDocument is the sole saved representation. */
import { readFile } from 'node:fs/promises';
import { DEFINITION } from './protocol.mts';
export * as inlineMapping from './inline-mapping.mts';
export { parse } from './parse.mts';
export { candidate as mappedCandidate } from './ranges.mts';
export { candidate } from './reconcile.mts';
export { render, renderBlock } from './render.mts';
export function version(): number { return DEFINITION.version; }
export const INSTRUCTIONS = await readFile(new URL('./syntax.md', import.meta.url), 'utf8');
