import {isJsonObject} from '@research-assistant/agent-core/primitives';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../storage/index.mts';
import {Error} from './error.mts';
import {resource} from './resource-grants.mts';

export const TEMPLATE_CATALOG_ID = 'global-reading-templates';

export interface PluginResourceHeader {
  readonly id: string;
  readonly kind: string;
  readonly ownerId: string | null;
  readonly title: string;
  readonly revision: number;
  readonly sourceUri: string;
}

export async function listPluginResources(store: AppStore, ownerId: string | null): Promise<readonly PluginResourceHeader[]> {
  const providers = store.textResources();
  const provider = providers?.first() ?? null;
  if (providers === null || provider === null) return [];
  try {
    const raw = await providers.inspect(provider, {action: 'list', ownerId});
    if (!isJsonObject(raw as JsonValue) || !Array.isArray((raw as Record<string, JsonValue>).items)) return [];
    return ((raw as Record<string, JsonValue>).items as JsonValue[])
      .filter(item => isJsonObject(item) && typeof item.id === 'string' && typeof item.title === 'string')
      .map(item => {
        const obj = item as Record<string, JsonValue>;
        return {
          id: String(obj.id),
          kind: typeof obj.kind === 'string' ? obj.kind : 'resource',
          ownerId: typeof obj.ownerId === 'string' ? obj.ownerId : null,
          title: String(obj.title),
          revision: typeof obj.revision === 'number' ? obj.revision : 0,
          sourceUri: typeof obj.sourceUri === 'string' ? obj.sourceUri : '',
        };
      });
  } catch {return [];}
}

export async function label(): Promise<string> {throw new Error('SourceUnavailable');}
export async function belongs(): Promise<boolean> {return false;}

export function accessCatalog(record: SubmissionRecord, write: boolean): boolean {
  return record.input.context.some(source => {
    const selected = resource(source);
    if (selected?.kind !== 'templateCatalog' || selected.resourceId !== TEMPLATE_CATALOG_ID) return false;
    if (!write) return true;
    try {
      if (source.anchor === null) return false;
      const anchor = decodeJsonValue(Buffer.from(source.anchor));
      return isJsonObject(anchor) && anchor.contextAccess === 'readWrite';
    } catch {return false;}
  });
}
