/** Kinds of submission a package provides to Agent sessions (plan 4.5, third extension
 * point). The kind is the resource kind a conversation binding names. A session of that
 * kind takes its system instructions from the providing package: the package declares
 * the preamble, and Core appends the fragments every host shares (`session-kinds.mts`).
 * The package also confirms the scope of a session of its kind: Core asks its declared
 * read operation before every model request of the session. A kind may also own the
 * preparation of its submissions: the package's write operation prepares one, or finds
 * it prepared, in a transaction of its own (`SessionPreparation` in
 * `agent/session-kinds.mts` is what it receives), and its read operation tells whether
 * one is prepared. */

import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';

export interface PluginSubmissionKind {
  /** The resource kind of the conversation binding, as stored. */
  readonly kind: string;
  /** The preamble of the instructions of a session of this kind. */
  readonly instructions: string;
  /** The package's read operation that confirms the scope of a session of this kind
   * (`SessionScopeCheck` in `agent/session-kinds.mts` is what it receives). */
  readonly check: {readonly operation: string; readonly capability: string};
  /** The operations that prepare a submission of this kind. Absent when the package
   * does not prepare them; then Core cannot prepare a submission of the kind. */
  readonly prepare?: {readonly operation: {readonly name: string; readonly capability: string};
    readonly lookup: {readonly name: string; readonly capability: string}};
}

const KIND = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;
const MAX_PREAMBLE_BYTES = 8192;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const object = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Readonly<Record<string, unknown>>, fields: readonly string[]) => Object.keys(value).every(key => fields.includes(key));

/** The `submissionKinds` of the manifest's `agent` section; `fail` reports the first
 * invalid field. A kind appears once in the section; each names a read operation of
 * the package's backend that confirms its scope, so a package without a backend
 * provides none. */
export function decodeSubmissionKinds(value: unknown, operations: readonly PluginDataOperation[], hasBackend: boolean, fail: (field: string) => never): readonly PluginSubmissionKind[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length === 0 || value.length > 16 || !hasBackend) return fail('agent.submissionKinds');
  const kinds = new Set<string>();
  return value.map((item, index) => {
    const field = `agent.submissionKinds[${index}]`;
    if (!object(item) || !exact(item, ['kind', 'instructions', 'check', 'prepare', 'lookup'])) return fail(field);
    if (typeof item.kind !== 'string' || !KIND.test(item.kind) || kinds.has(item.kind)) return fail(`${field}.kind`);
    kinds.add(item.kind);
    // The preamble is text: not blank, within the budget, and free of control characters but tabs and newlines.
    if (typeof item.instructions !== 'string' || item.instructions.trim() === '' || Buffer.byteLength(item.instructions) > MAX_PREAMBLE_BYTES || CONTROL.test(item.instructions)) return fail(`${field}.instructions`);
    // An operation the package does not declare, or a write one, cannot confirm a scope.
    const operation = typeof item.check === 'string' ? operations.find(candidate => candidate.name === item.check) : undefined;
    if (operation === undefined || operation.access !== 'read') return fail(`${field}.check`);
    // Preparing is a write; telling whether a submission is prepared is a read. A kind names both or neither.
    const declared = (name: unknown, access: 'read' | 'write') => typeof name === 'string' ? operations.find(candidate => candidate.name === name) : undefined;
    const prepare = declared(item.prepare, 'write'), lookup = declared(item.lookup, 'read');
    if ((item.prepare === undefined) !== (item.lookup === undefined) || (item.prepare !== undefined && (prepare === undefined || prepare.access !== 'write'))) return fail(`${field}.prepare`);
    if (item.lookup !== undefined && (lookup === undefined || lookup.access !== 'read')) return fail(`${field}.lookup`);
    return {kind: item.kind, instructions: item.instructions, check: {operation: operation.name, capability: operation.capability},
      ...(prepare === undefined || lookup === undefined ? {} : {prepare: {operation: {name: prepare.name, capability: prepare.capability}, lookup: {name: lookup.name, capability: lookup.capability}}})};
  });
}
