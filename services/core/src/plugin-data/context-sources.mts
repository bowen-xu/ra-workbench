/** Context sources a package reads on demand for Agent sessions (plan 4.5, second
 * extension point). A session's context names its sources by kind. When a tool
 * needs the current content of a source whose kind a package provides, Core asks
 * the package's declared read operation instead of reading the source itself. */
import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';
import {RESOURCE_KINDS, type ResourceKind} from '../agent/context-session/sources/contracts.mts';

export interface PluginContextSource {
  readonly kind: ResourceKind;
  readonly operation: string;
  readonly capability: string;
}

const object = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Readonly<Record<string, unknown>>, fields: readonly string[]) => Object.keys(value).every(key => fields.includes(key));

/** The `contextSources` of the manifest's `agent` section. A source is read by one
 * declared read operation of the package's backend; `fail` reports the first
 * invalid field. A kind appears once, and a package without a backend has nothing
 * to read with. */
export function decodeContextSources(value: unknown, operations: readonly PluginDataOperation[], hasBackend: boolean, fail: (field: string) => never): readonly PluginContextSource[] {
  if (value === undefined) return [];
  // There are as many entries at most as there are kinds, one for each.
  if (!Array.isArray(value) || value.length === 0 || value.length > RESOURCE_KINDS.length || !hasBackend) return fail('agent.contextSources');
  const kinds = new Set<string>();
  return value.map((item, index) => {
    const field = `agent.contextSources[${index}]`;
    if (!object(item) || !exact(item, ['kind', 'operation'])) return fail(field);
    if (typeof item.kind !== 'string' || !RESOURCE_KINDS.includes(item.kind as ResourceKind) || kinds.has(item.kind)) return fail(`${field}.kind`);
    kinds.add(item.kind);
    // An operation the package does not declare, or a write one, cannot read a source.
    const operation = typeof item.operation === 'string' ? operations.find(candidate => candidate.name === item.operation) : undefined;
    if (operation === undefined || operation.access !== 'read') return fail(`${field}.operation`);
    return {kind: item.kind as ResourceKind, operation: operation.name, capability: operation.capability};
  });
}
