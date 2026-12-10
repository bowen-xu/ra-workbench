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
import type {PluginAgentTool} from './agent-tools.mts';

/** Plugin-declared sandboxed workspace build tool attached to a submission kind.
 * Core owns the sandboxed process execution on the active workspace lease and
 * ephemeral output persistence; the plugin owns toolchain probing, recipe
 * planning, and diagnostic parsing via read-only backend operations. */
export interface PluginWorkspaceBuildSpec {
  readonly toolName: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly planOperation: {readonly name: string; readonly capability: string};
  readonly parseOperation: {readonly name: string; readonly capability: string};
  readonly artifactsRoot: string;
  readonly artifactsSubdir: string;
  readonly identityResourceKey: string;
}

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
  /** Read-only Agent tools exposed only to sessions of this kind. Core passes
   * `{session: {conversationId, resourceKind, resourceId}, arguments}` as payload. */
  readonly tools?: readonly PluginAgentTool[];
  /** Optional sandboxed workspace build tool for sessions of this kind. */
  readonly workspaceBuild?: PluginWorkspaceBuildSpec;
}

const KIND = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;
const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/u;
const PATH_SEGMENT = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const IDENTITY_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;
const MAX_PREAMBLE_BYTES = 8192;
const MAX_TOOLS = 32;
const MAX_DESCRIPTION_BYTES = 8192;
const MAX_PARAMETERS_BYTES = 32768;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const object = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Readonly<Record<string, unknown>>, fields: readonly string[]) => Object.keys(value).every(key => fields.includes(key));

function decodeKindTools(
  raw: unknown,
  operations: readonly PluginDataOperation[],
  prefix: string,
  fail: (field: string) => never,
): readonly PluginAgentTool[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_TOOLS) return fail(prefix);
  const names = new Set<string>();
  return raw.map((entry, idx) => {
    const field = `${prefix}[${idx}]`;
    if (!object(entry) || !exact(entry, ['name', 'description', 'parameters', 'operation'])) return fail(field);
    if (typeof entry.name !== 'string' || !TOOL_NAME.test(entry.name) || names.has(entry.name)) return fail(`${field}.name`);
    names.add(entry.name);
    if (typeof entry.description !== 'string' || entry.description.trim() === '' || CONTROL.test(entry.description)
      || Buffer.byteLength(entry.description) > MAX_DESCRIPTION_BYTES) return fail(`${field}.description`);
    const parameters = entry.parameters;
    if (!object(parameters) || (parameters.type !== undefined && parameters.type !== 'object')
      || Buffer.byteLength(JSON.stringify(parameters)) > MAX_PARAMETERS_BYTES) return fail(`${field}.parameters`);
    const op = typeof entry.operation === 'string' ? operations.find(c => c.name === entry.operation) : undefined;
    if (op === undefined || op.access !== 'read') return fail(`${field}.operation`);
    return {name: entry.name, description: entry.description, parameters, operation: op.name, capability: op.capability};
  });
}

function decodeWorkspaceBuild(
  raw: unknown,
  operations: readonly PluginDataOperation[],
  prefix: string,
  fail: (field: string) => never,
): PluginWorkspaceBuildSpec | undefined {
  if (raw === undefined) return undefined;
  if (!object(raw) || !exact(raw, ['toolName', 'description', 'parameters', 'planOperation', 'parseOperation', 'artifactsRoot', 'artifactsSubdir', 'identityResourceKey'])) return fail(prefix);
  if (typeof raw.toolName !== 'string' || !TOOL_NAME.test(raw.toolName)) return fail(`${prefix}.toolName`);
  if (typeof raw.description !== 'string' || raw.description.trim() === '' || CONTROL.test(raw.description)
    || Buffer.byteLength(raw.description) > MAX_DESCRIPTION_BYTES) return fail(`${prefix}.description`);
  if (!object(raw.parameters) || (raw.parameters.type !== undefined && raw.parameters.type !== 'object')
    || Buffer.byteLength(JSON.stringify(raw.parameters)) > MAX_PARAMETERS_BYTES) return fail(`${prefix}.parameters`);
  const planOp = typeof raw.planOperation === 'string' ? operations.find(c => c.name === raw.planOperation) : undefined;
  if (planOp === undefined || planOp.access !== 'read') return fail(`${prefix}.planOperation`);
  const parseOp = typeof raw.parseOperation === 'string' ? operations.find(c => c.name === raw.parseOperation) : undefined;
  if (parseOp === undefined || parseOp.access !== 'read') return fail(`${prefix}.parseOperation`);
  if (typeof raw.artifactsRoot !== 'string' || !PATH_SEGMENT.test(raw.artifactsRoot)) return fail(`${prefix}.artifactsRoot`);
  if (typeof raw.artifactsSubdir !== 'string' || !PATH_SEGMENT.test(raw.artifactsSubdir)) return fail(`${prefix}.artifactsSubdir`);
  const identityResourceKey = raw.identityResourceKey === undefined ? 'resourceId' : raw.identityResourceKey;
  if (typeof identityResourceKey !== 'string' || !IDENTITY_KEY.test(identityResourceKey)) return fail(`${prefix}.identityResourceKey`);
  return {
    toolName: raw.toolName,
    description: raw.description,
    parameters: raw.parameters,
    planOperation: {name: planOp.name, capability: planOp.capability},
    parseOperation: {name: parseOp.name, capability: parseOp.capability},
    artifactsRoot: raw.artifactsRoot,
    artifactsSubdir: raw.artifactsSubdir,
    identityResourceKey,
  };
}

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
    if (!object(item) || !exact(item, ['kind', 'instructions', 'check', 'prepare', 'lookup', 'tools', 'workspaceBuild'])) return fail(field);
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
    const tools = decodeKindTools(item.tools, operations, `${field}.tools`, fail);
    const workspaceBuild = decodeWorkspaceBuild(item.workspaceBuild, operations, `${field}.workspaceBuild`, fail);
    return {kind: item.kind, instructions: item.instructions, check: {operation: operation.name, capability: operation.capability},
      ...(prepare === undefined || lookup === undefined ? {} : {prepare: {operation: {name: prepare.name, capability: prepare.capability}, lookup: {name: lookup.name, capability: lookup.capability}}}),
      ...(tools === undefined ? {} : {tools}),
      ...(workspaceBuild === undefined ? {} : {workspaceBuild})};
  });
}
