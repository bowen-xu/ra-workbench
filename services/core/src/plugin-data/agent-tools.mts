/** Agent tools a package declares over its own operations (plan 4.5, first extension
 * point). The declaration is validated with the package's data before anything runs.
 * A tool must be backed by an operation the package declares and its backend serves:
 * - `'readonly'` tools (the default when `sideEffect` is omitted) must bind `'read'`
 *   operations, may run in parallel unless `concurrency: 'serial'`, and are safe to drop
 *   on cancellation.
 * - `'mutating'` tools may bind `'write'` (or `'read'`) operations, always execute
 *   serially (`concurrency: 'serial'`) with durable two-phase result receipts, and when
 *   `riskLevel: 'risky'` (or `requiresApproval: true`) pause for interactive user
 *   approval unless already granted for the session. */
import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';
import {isValidResourceKind} from '../agent/context-session/sources/contracts.mts';

export type PluginAgentToolSideEffect = 'readonly' | 'mutating';
export type PluginAgentToolConcurrency = 'parallel' | 'serial';
export type PluginAgentToolRiskLevel = 'safe' | 'risky';
export type PluginAgentToolResourceAccessMode = 'read' | 'write';
export type PluginAgentToolMissingResourcePolicy = 'deny' | 'approval';

/** Core-enforced object-level context authorization declaration for a plugin tool. */
export interface PluginAgentToolResourceAccess {
  /** Context resource kind owned/checked by this tool (e.g. 'diagram'). */
  readonly kind: string;
  /** Tool argument property carrying the target resourceId (e.g. 'diagramId'). */
  readonly idArg: string;
  /** Required context access level on the target object. */
  readonly mode: PluginAgentToolResourceAccessMode;
  /** Behavior when `idArg` is omitted/empty: 'deny' (default) or 'approval' (write creation only). */
  readonly whenMissing?: PluginAgentToolMissingResourcePolicy;
  /** Optional boolean argument that disables persistence when true (e.g. 'dryRun'). */
  readonly dryRunArg?: string;
  /** Optional result field holding a newly created resourceId to auto-attach as readWrite in context. */
  readonly createdIdResultField?: string;
}

export interface PluginAgentTool {
  readonly name: string;
  readonly description: string;
  /** The JSON Schema of the arguments, shown to the model; the package judges their meaning. */
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly operation: string;
  readonly capability: string;
  readonly sideEffect?: PluginAgentToolSideEffect;
  readonly concurrency?: PluginAgentToolConcurrency;
  readonly riskLevel?: PluginAgentToolRiskLevel;
  readonly requiresApproval?: boolean;
  readonly requiresResultReceipt?: boolean;
  readonly resourceAccess?: PluginAgentToolResourceAccess;
}

export interface PluginAgentToolSemantics {
  readonly sideEffect: PluginAgentToolSideEffect;
  readonly concurrency: PluginAgentToolConcurrency;
  readonly riskLevel: PluginAgentToolRiskLevel;
  readonly requiresApproval: boolean;
  readonly requiresResultReceipt: boolean;
}

export function resolvePluginAgentToolSemantics(tool: PluginAgentTool): PluginAgentToolSemantics {
  const sideEffect: PluginAgentToolSideEffect = tool.sideEffect ?? 'readonly';
  const concurrency: PluginAgentToolConcurrency = tool.concurrency ?? (sideEffect === 'mutating' ? 'serial' : 'parallel');
  const riskLevel: PluginAgentToolRiskLevel = tool.riskLevel ?? 'safe';
  const requiresApproval = tool.requiresApproval ?? (sideEffect === 'mutating' && riskLevel === 'risky');
  const requiresResultReceipt = tool.requiresResultReceipt ?? (sideEffect === 'mutating');
  return {sideEffect, concurrency, riskLevel, requiresApproval, requiresResultReceipt};
}

const MAX_TOOLS = 32;
const MAX_DESCRIPTION_BYTES = 8192;
const MAX_PARAMETERS_BYTES = 32768;
const NAME = /^[a-z][a-z0-9_]{0,63}$/u;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const ARG_NAME = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/u;
const RESOURCE_ACCESS_FIELDS = ['kind', 'idArg', 'mode', 'whenMissing', 'dryRunArg', 'createdIdResultField'];
const FIELDS = [
  'name',
  'description',
  'parameters',
  'operation',
  'sideEffect',
  'concurrency',
  'riskLevel',
  'requiresApproval',
  'requiresResultReceipt',
  'resourceAccess',
];

const object = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Readonly<Record<string, unknown>>, fields: readonly string[]) => Object.keys(value).every(key => fields.includes(key));

export function decodeSinglePluginAgentTool(
  item: unknown,
  operations: readonly PluginDataOperation[],
  field: string,
  names: Set<string>,
  fail: (field: string) => never,
): PluginAgentTool {
  if (!object(item) || !exact(item, FIELDS)) return fail(field);
  if (typeof item.name !== 'string' || !NAME.test(item.name) || names.has(item.name)) return fail(`${field}.name`);
  names.add(item.name);
  if (typeof item.description !== 'string' || item.description.trim() === '' || CONTROL.test(item.description)
    || Buffer.byteLength(item.description) > MAX_DESCRIPTION_BYTES) return fail(`${field}.description`);
  const parameters = item.parameters;
  if (!object(parameters) || (parameters.type !== undefined && parameters.type !== 'object')
    || Buffer.byteLength(JSON.stringify(parameters)) > MAX_PARAMETERS_BYTES) return fail(`${field}.parameters`);

  let sideEffect: PluginAgentToolSideEffect | undefined;
  if (item.sideEffect !== undefined) {
    if (item.sideEffect !== 'readonly' && item.sideEffect !== 'mutating') return fail(`${field}.sideEffect`);
    sideEffect = item.sideEffect;
  }
  const effectiveSideEffect: PluginAgentToolSideEffect = sideEffect ?? 'readonly';

  const operation = typeof item.operation === 'string' ? operations.find(candidate => candidate.name === item.operation) : undefined;
  if (operation === undefined) return fail(`${field}.operation`);
  if (effectiveSideEffect === 'readonly' && operation.access !== 'read') return fail(`${field}.operation`);

  let concurrency: PluginAgentToolConcurrency | undefined;
  if (item.concurrency !== undefined) {
    if (item.concurrency !== 'parallel' && item.concurrency !== 'serial') return fail(`${field}.concurrency`);
    if (effectiveSideEffect === 'mutating' && item.concurrency === 'parallel') return fail(`${field}.concurrency`);
    concurrency = item.concurrency;
  }

  let riskLevel: PluginAgentToolRiskLevel | undefined;
  if (item.riskLevel !== undefined) {
    if (item.riskLevel !== 'safe' && item.riskLevel !== 'risky') return fail(`${field}.riskLevel`);
    if (effectiveSideEffect === 'readonly' && item.riskLevel === 'risky') return fail(`${field}.riskLevel`);
    riskLevel = item.riskLevel;
  }
  const effectiveRiskLevel: PluginAgentToolRiskLevel = riskLevel ?? 'safe';

  let requiresApproval: boolean | undefined;
  if (item.requiresApproval !== undefined) {
    if (typeof item.requiresApproval !== 'boolean') return fail(`${field}.requiresApproval`);
    if (effectiveSideEffect === 'readonly' && item.requiresApproval) return fail(`${field}.requiresApproval`);
    if (effectiveRiskLevel === 'risky' && !item.requiresApproval) return fail(`${field}.requiresApproval`);
    requiresApproval = item.requiresApproval;
  }

  let requiresResultReceipt: boolean | undefined;
  if (item.requiresResultReceipt !== undefined) {
    if (typeof item.requiresResultReceipt !== 'boolean') return fail(`${field}.requiresResultReceipt`);
    if (effectiveSideEffect === 'mutating' && !item.requiresResultReceipt) return fail(`${field}.requiresResultReceipt`);
    requiresResultReceipt = item.requiresResultReceipt;
  }

  let resourceAccess: PluginAgentToolResourceAccess | undefined;
  if (item.resourceAccess !== undefined) {
    const ra = item.resourceAccess;
    const raField = `${field}.resourceAccess`;
    if (!object(ra) || !exact(ra, RESOURCE_ACCESS_FIELDS)) return fail(raField);
    if (!isValidResourceKind(ra.kind)) return fail(`${raField}.kind`);
    if (typeof ra.idArg !== 'string' || !ARG_NAME.test(ra.idArg)) return fail(`${raField}.idArg`);
    if (ra.mode !== 'read' && ra.mode !== 'write') return fail(`${raField}.mode`);
    if (effectiveSideEffect === 'readonly' && ra.mode === 'write') return fail(`${raField}.mode`);
    let whenMissing: PluginAgentToolMissingResourcePolicy | undefined;
    if (ra.whenMissing !== undefined) {
      if (ra.whenMissing !== 'deny' && ra.whenMissing !== 'approval') return fail(`${raField}.whenMissing`);
      if (ra.whenMissing === 'approval' && ra.mode !== 'write') return fail(`${raField}.whenMissing`);
      whenMissing = ra.whenMissing;
    }
    let dryRunArg: string | undefined;
    if (ra.dryRunArg !== undefined) {
      if (typeof ra.dryRunArg !== 'string' || !ARG_NAME.test(ra.dryRunArg)) return fail(`${raField}.dryRunArg`);
      dryRunArg = ra.dryRunArg;
    }
    let createdIdResultField: string | undefined;
    if (ra.createdIdResultField !== undefined) {
      if (typeof ra.createdIdResultField !== 'string' || !ARG_NAME.test(ra.createdIdResultField) || ra.mode !== 'write') {
        return fail(`${raField}.createdIdResultField`);
      }
      createdIdResultField = ra.createdIdResultField;
    }
    resourceAccess = {
      kind: ra.kind,
      idArg: ra.idArg,
      mode: ra.mode,
      ...(whenMissing !== undefined ? {whenMissing} : {}),
      ...(dryRunArg !== undefined ? {dryRunArg} : {}),
      ...(createdIdResultField !== undefined ? {createdIdResultField} : {}),
    };
  }

  // Fail-closed invariant: every mutating plugin tool must declare either Core-enforced
  // object-level write authorization (`resourceAccess.mode === 'write'`) or interactive approval.
  const effectiveRequiresApproval = requiresApproval ?? (effectiveSideEffect === 'mutating' && effectiveRiskLevel === 'risky');
  if (effectiveSideEffect === 'mutating' && resourceAccess?.mode !== 'write' && !effectiveRequiresApproval) {
    return fail(`${field}.requiresApproval`);
  }

  return {
    name: item.name,
    description: item.description,
    parameters,
    operation: operation.name,
    capability: operation.capability,
    ...(sideEffect !== undefined ? {sideEffect} : {}),
    ...(concurrency !== undefined ? {concurrency} : {}),
    ...(riskLevel !== undefined ? {riskLevel} : {}),
    ...(requiresApproval !== undefined ? {requiresApproval} : {}),
    ...(requiresResultReceipt !== undefined ? {requiresResultReceipt} : {}),
    ...(resourceAccess !== undefined ? {resourceAccess} : {}),
  };
}

/** The tools of the manifest's `agent` section. `fail` reports the first invalid field. */
export function decodeAgentTools(value: unknown, operations: readonly PluginDataOperation[], hasBackend: boolean, fail: (field: string) => never): readonly PluginAgentTool[] {
  if (value === undefined) return [];
  if (!object(value) || !exact(value, ['tools', 'contextSources', 'submissionKinds', 'aiTasks', 'systemDocuments', 'textResources', 'mcp'])) return fail('agent');
  const tools = value.tools;
  if (tools === undefined) return [];
  // Tools are operations of the package's backend; there is nothing to run them without one.
  if (!Array.isArray(tools) || tools.length === 0 || tools.length > MAX_TOOLS || !hasBackend) return fail('agent.tools');
  const names = new Set<string>();
  return tools.map((item, index) => decodeSinglePluginAgentTool(item, operations, `agent.tools[${index}]`, names, fail));
}
