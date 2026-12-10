/** Agent tools a package declares over its own read operations (plan 4.5, first
 * extension point). The declaration is validated with the package's data before
 * anything runs. A tool must be backed by an operation the package declares and its
 * backend serves; the first increment admits read operations only, because a write
 * tool needs an approval design that does not exist yet. The `agent` section also
 * carries the context sources of `context-sources.mts`. */
import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';

export interface PluginAgentTool {
  readonly name: string;
  readonly description: string;
  /** The JSON Schema of the arguments, shown to the model; the package judges their meaning. */
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly operation: string;
  readonly capability: string;
}

const MAX_TOOLS = 32;
const MAX_DESCRIPTION_BYTES = 8192;
const MAX_PARAMETERS_BYTES = 32768;
const NAME = /^[a-z][a-z0-9_]{0,63}$/u;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const FIELDS = ['name', 'description', 'parameters', 'operation'];

const object = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Readonly<Record<string, unknown>>, fields: readonly string[]) => Object.keys(value).every(key => fields.includes(key));

/** The tools of the manifest's `agent` section. `fail` reports the first invalid field. */
export function decodeAgentTools(value: unknown, operations: readonly PluginDataOperation[], hasBackend: boolean, fail: (field: string) => never): readonly PluginAgentTool[] {
  if (value === undefined) return [];
  if (!object(value) || !exact(value, ['tools', 'contextSources', 'submissionKinds', 'aiTasks', 'systemDocuments', 'textResources', 'mcp'])) return fail('agent');
  const tools = value.tools;
  if (tools === undefined) return [];
  // Tools are operations of the package's backend; there is nothing to run them without one.
  if (!Array.isArray(tools) || tools.length === 0 || tools.length > MAX_TOOLS || !hasBackend) return fail('agent.tools');
  const names = new Set<string>();
  return tools.map((item, index) => {
    const field = `agent.tools[${index}]`;
    if (!object(item) || !exact(item, FIELDS)) return fail(field);
    if (typeof item.name !== 'string' || !NAME.test(item.name) || names.has(item.name)) return fail(`${field}.name`);
    names.add(item.name);
    if (typeof item.description !== 'string' || item.description.trim() === '' || CONTROL.test(item.description)
      || Buffer.byteLength(item.description) > MAX_DESCRIPTION_BYTES) return fail(`${field}.description`);
    const parameters = item.parameters;
    if (!object(parameters) || (parameters.type !== undefined && parameters.type !== 'object')
      || Buffer.byteLength(JSON.stringify(parameters)) > MAX_PARAMETERS_BYTES) return fail(`${field}.parameters`);
    const operation = typeof item.operation === 'string' ? operations.find(candidate => candidate.name === item.operation) : undefined;
    // An operation the package does not declare, or a write one, cannot back a tool.
    if (operation === undefined || operation.access !== 'read') return fail(`${field}.operation`);
    return {name: item.name, description: item.description, parameters, operation: operation.name, capability: operation.capability};
  });
}
