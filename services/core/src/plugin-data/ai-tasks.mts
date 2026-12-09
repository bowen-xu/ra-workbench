// Packages declare the AI task kinds they handle for Core's AI execution ledger.
// Each task pairs a read operation that prepares model messages and a write
// operation that commits the generated output into the package's own tables.
import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';

const MAX_TASKS = 32;
const KIND = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;
const RESERVED_STAGE_STATUSES = new Set(['running', 'completed', 'failed', 'canceled']);
const FIELDS = ['kind', 'prepare', 'commit', 'stages'];
const STAGES_FIELDS = ['prepare', 'commit'];
const DEFAULT_STAGES: PluginAiTaskStages = Object.freeze({prepare: 'preparing', commit: 'committing'});

const object = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Readonly<Record<string, unknown>>, fields: readonly string[]): boolean =>
  Object.keys(value).every(key => fields.includes(key));

export interface PluginAiTaskOperation {
  readonly operation: string;
  readonly capability: string;
}

export interface PluginAiTaskStages {
  readonly prepare: string;
  readonly commit: string;
}

export interface PluginAiTask {
  readonly kind: string;
  readonly prepare: PluginAiTaskOperation;
  readonly commit: PluginAiTaskOperation;
  readonly stages: PluginAiTaskStages;
}

function decodeStages(value: unknown, field: string, fail: (field: string) => never): PluginAiTaskStages {
  if (value === undefined) return DEFAULT_STAGES;
  if (!object(value) || !exact(value, STAGES_FIELDS)) return fail(field);
  const prepare = value.prepare === undefined ? DEFAULT_STAGES.prepare : value.prepare;
  if (typeof prepare !== 'string' || !KIND.test(prepare) || RESERVED_STAGE_STATUSES.has(prepare)) {
    return fail(`${field}.prepare`);
  }
  const commit = value.commit === undefined ? DEFAULT_STAGES.commit : value.commit;
  if (typeof commit !== 'string' || !KIND.test(commit) || RESERVED_STAGE_STATUSES.has(commit)) {
    return fail(`${field}.commit`);
  }
  return Object.freeze({prepare, commit});
}

function resolveOperation(
  value: unknown,
  access: 'read' | 'write',
  operations: readonly PluginDataOperation[],
  field: string,
  fail: (field: string) => never,
): PluginAiTaskOperation {
  if (typeof value !== 'string') return fail(field);
  const matched = operations.find(operation => operation.name === value);
  if (matched === undefined || matched.access !== access) return fail(field);
  return Object.freeze({operation: matched.name, capability: matched.capability});
}

/** Validates the `agent.aiTasks` section against the package's backend and operations. */
export function decodeAiTasks(
  value: unknown,
  operations: readonly PluginDataOperation[],
  hasBackend: boolean,
  fail: (field: string) => never,
): readonly PluginAiTask[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TASKS || !hasBackend) return fail('agent.aiTasks');
  const seen = new Set<string>();
  return value.map((item, index) => {
    const field = `agent.aiTasks[${index}]`;
    if (!object(item) || !exact(item, FIELDS)) return fail(field);
    if (typeof item.kind !== 'string' || !KIND.test(item.kind) || seen.has(item.kind)) return fail(`${field}.kind`);
    seen.add(item.kind);
    const prepare = resolveOperation(item.prepare, 'read', operations, `${field}.prepare`, fail);
    const commit = resolveOperation(item.commit, 'write', operations, `${field}.commit`, fail);
    const stages = decodeStages(item.stages, `${field}.stages`, fail);
    return Object.freeze({kind: item.kind, prepare, commit, stages});
  });
}
