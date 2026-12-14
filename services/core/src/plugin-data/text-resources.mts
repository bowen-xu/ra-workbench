/** Plugin-owned editable text resources declared in `manifest.agent.textResources`. */
import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {PluginToolRunner} from '../agent/plugin-tools.mts';

export interface PluginTextResource {
  readonly id: string;
  readonly pathPrefixes: readonly string[];
  readonly catalogPath?: string;
  readonly catalogId?: string;
  readonly catalogLabel?: string;
  readonly inspectOperation: string;
  readonly inspectCapability: string;
  readonly writeOperation: string;
  readonly writeCapability: string;
}

export interface TextResourceProvider extends PluginTextResource {
  readonly pluginId: string;
  readonly packageKey: string;
}

const MAX_RESOURCES = 16;
const ID = /^[a-z][a-z0-9_-]{0,63}$/u;
const FIELDS = ['id', 'pathPrefixes', 'catalogPath', 'catalogId', 'catalogLabel', 'inspectOperation', 'writeOperation'];
const object = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Readonly<Record<string, unknown>>, fields: readonly string[]) => Object.keys(value).every(key => fields.includes(key));

export function decodeTextResources(value: unknown, operations: readonly PluginDataOperation[], hasBackend: boolean, fail: (field: string) => never): readonly PluginTextResource[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_RESOURCES || !hasBackend) return fail('agent.textResources');
  const ids = new Set<string>();
  return value.map((item, index) => {
    const field = `agent.textResources[${index}]`;
    if (!object(item) || !exact(item, FIELDS)) return fail(field);
    if (typeof item.id !== 'string' || !ID.test(item.id) || ids.has(item.id)) return fail(`${field}.id`);
    ids.add(item.id);
    if (!Array.isArray(item.pathPrefixes) || item.pathPrefixes.length === 0 || item.pathPrefixes.length > 8
      || item.pathPrefixes.some(p => typeof p !== 'string' || !p.startsWith('source://'))) return fail(`${field}.pathPrefixes`);
    if (item.catalogPath !== undefined && (typeof item.catalogPath !== 'string' || !item.catalogPath.startsWith('source://'))) return fail(`${field}.catalogPath`);
    if (item.catalogId !== undefined && (typeof item.catalogId !== 'string' || item.catalogId.trim() === '')) return fail(`${field}.catalogId`);
    if (item.catalogLabel !== undefined && (typeof item.catalogLabel !== 'string' || item.catalogLabel.trim() === '')) return fail(`${field}.catalogLabel`);
    const inspectOp = typeof item.inspectOperation === 'string' ? operations.find(op => op.name === item.inspectOperation) : undefined;
    if (inspectOp === undefined || inspectOp.access !== 'read') return fail(`${field}.inspectOperation`);
    const writeOp = typeof item.writeOperation === 'string' ? operations.find(op => op.name === item.writeOperation) : undefined;
    if (writeOp === undefined || writeOp.access !== 'write') return fail(`${field}.writeOperation`);
    return {
      id: item.id,
      pathPrefixes: [...item.pathPrefixes] as string[],
      ...(item.catalogPath === undefined ? {} : {catalogPath: item.catalogPath}),
      ...(item.catalogId === undefined ? {} : {catalogId: item.catalogId}),
      ...(item.catalogLabel === undefined ? {} : {catalogLabel: item.catalogLabel}),
      inspectOperation: inspectOp.name,
      inspectCapability: inspectOp.capability,
      writeOperation: writeOp.name,
      writeCapability: writeOp.capability,
    };
  });
}

export class TextResourceProviders {
  private constructor(private readonly list: readonly TextResourceProvider[], private readonly run: PluginToolRunner) {}

  static new(packages: readonly {readonly pluginId: string; readonly packageKey: string; readonly textResources?: readonly PluginTextResource[]}[],
    run: PluginToolRunner): {readonly providers: TextResourceProviders | null; readonly conflicts: readonly string[]} {
    const byId = new Map<string, number>();
    for (const pkg of packages) for (const res of pkg.textResources ?? []) byId.set(res.id, (byId.get(res.id) ?? 0) + 1);
    const items: TextResourceProvider[] = [], conflicts = new Set<string>();
    for (const pkg of packages) {
      for (const res of pkg.textResources ?? []) {
        if ((byId.get(res.id) ?? 0) > 1) {conflicts.add(res.id); continue;}
        items.push({pluginId: pkg.pluginId, packageKey: pkg.packageKey, ...res});
      }
    }
    return {providers: items.length === 0 ? null : new TextResourceProviders(Object.freeze(items), run), conflicts: Object.freeze([...conflicts].sort())};
  }

  all(): readonly TextResourceProvider[] {return this.list;}
  first(): TextResourceProvider | null {return this.list[0] ?? null;}
  matchPath(pathValue: string): TextResourceProvider | null {
    for (const provider of this.list) {
      if (provider.pathPrefixes.some(prefix => pathValue === prefix || pathValue.startsWith(prefix))) return provider;
    }
    return null;
  }
  byCatalogId(catalogId: string): TextResourceProvider | null {
    return this.list.find(provider => provider.catalogId === catalogId) ?? null;
  }

  inspect(provider: TextResourceProvider, request: JsonValue, signal?: AbortSignal): Promise<unknown> {
    return this.run({
      packageKey: provider.packageKey,
      capability: provider.inspectCapability,
      operation: provider.inspectOperation,
      payload: {request},
      ...(signal === undefined ? {} : {signal}),
    });
  }

  write(provider: TextResourceProvider, request: JsonValue, signal?: AbortSignal): Promise<unknown> {
    const requestId = object(request) && typeof request.requestId === 'string' && request.requestId.length > 0
      ? request.requestId
      : undefined;
    return this.run({
      packageKey: provider.packageKey,
      capability: provider.writeCapability,
      operation: provider.writeOperation,
      payload: {request},
      ...(requestId === undefined ? {} : {requestId}),
      ...(signal === undefined ? {} : {signal}),
    });
  }
}
