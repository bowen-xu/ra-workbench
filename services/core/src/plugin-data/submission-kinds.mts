/** Kinds of submission a package provides to Agent sessions (plan 4.5, third extension
 * point). The kind is the resource kind a conversation binding names. A session of that
 * kind takes its system instructions from the providing package: the package declares
 * the preamble, and Core appends the fragments every host shares (`session-kinds.mts`). */

export interface PluginSubmissionKind {
  /** The resource kind of the conversation binding, as stored. */
  readonly kind: string;
  /** The preamble of the instructions of a session of this kind. */
  readonly instructions: string;
}

const KIND = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;
const MAX_PREAMBLE_BYTES = 8192;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const object = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Readonly<Record<string, unknown>>, fields: readonly string[]) => Object.keys(value).every(key => fields.includes(key));

/** The `submissionKinds` of the manifest's `agent` section; `fail` reports the first
 * invalid field. A kind appears once in the section. */
export function decodeSubmissionKinds(value: unknown, fail: (field: string) => never): readonly PluginSubmissionKind[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length === 0 || value.length > 16) return fail('agent.submissionKinds');
  const kinds = new Set<string>();
  return value.map((item, index) => {
    const field = `agent.submissionKinds[${index}]`;
    if (!object(item) || !exact(item, ['kind', 'instructions'])) return fail(field);
    if (typeof item.kind !== 'string' || !KIND.test(item.kind) || kinds.has(item.kind)) return fail(`${field}.kind`);
    kinds.add(item.kind);
    // The preamble is text: not blank, within the budget, and free of control characters but tabs and newlines.
    if (typeof item.instructions !== 'string' || item.instructions.trim() === '' || Buffer.byteLength(item.instructions) > MAX_PREAMBLE_BYTES || CONTROL.test(item.instructions)) return fail(`${field}.instructions`);
    return {kind: item.kind, instructions: item.instructions};
  });
}
