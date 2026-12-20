/** Request-local label observations (plan 6.5). Ask before the caller takes a
 * connection: the provider's operation needs that same SQL owner. Absence of a
 * declaration is different from a provider confirming that the resource is gone. */
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../../storage/index.mts';
import { Error } from './error.mts';
import { ResourceSerde, type Resource } from './sources/contracts.mts';
import type { InventoryAnswers } from './inventory-questions.mts';
import type { OwnershipAnswers } from './ownership-questions.mts';

export type LabelAnswer = string | null | Error;
export type LabelAnswers = ReadonlyMap<string, LabelAnswer>;

export interface PreparationObservations {
  readonly resourceId: string;
  readonly selections: readonly string[];
  readonly labels: LabelAnswers;
  readonly inventories?: InventoryAnswers;
  readonly origins?: Map<string, string>;
  readonly ownership?: OwnershipAnswers;
}

export function labelIdentity(resource: Resource): string {
  return Buffer.from(ResourceSerde.encode(resource)).toString();
}

export async function askLabels(store: AppStore, resources: readonly Resource[], signal?: AbortSignal): Promise<LabelAnswers> {
  const answers = new Map<string, string | null>();
  const providers = store.contextSourceProviders();
  if (providers === null)
    return answers;
  for (const resource of resources) {
    signal?.throwIfAborted();
    if (providers.provider(resource.kind)?.label === undefined)
      continue;
    const key = labelIdentity(resource);
    if (answers.has(key))
      continue;
    let answer: unknown;
    try {
      answer = await providers.question(resource.kind, 'label', { question: 'label', resource: decodeJsonValue(ResourceSerde.encode(resource)) }, signal);
    } catch (cause) {
      signal?.throwIfAborted();
      throw new Error('Unavailable', { cause });
    }
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) {
      throw new Error('Unavailable');
    }
    const row = answer as Record<string, unknown>;
    let identity: string;
    try {
      if (typeof row.resource !== 'object' || row.resource === null) {
        throw new Error('Unavailable');
      }
      const bytes = Buffer.from(JSON.stringify(row.resource, (_k, v: unknown) => typeof v === 'bigint' ? Number(v) : v));
      identity = labelIdentity(ResourceSerde.decode(bytes));
    } catch (cause) {
      throw new Error('Unavailable', { cause });
    }
    if (identity !== key || row.label !== null && typeof row.label !== 'string') {
      throw new Error('Unavailable');
    }
    answers.set(key, row.label as string | null);
  }
  return answers;
}

export async function observePreparationLabels(store: AppStore, resources: readonly Resource[], signal?: AbortSignal): Promise<LabelAnswers> {
  const answers = new Map<string, LabelAnswer>();
  if (resources.length > 32)
    return answers;
  const eligibleGroup = (resource: Resource): boolean => 'parts' in resource && resource.kind !== 'noteGroup' && resource.newMemberAccess !== null;
  const hasGroups = resources.some(resource => 'parts' in resource);
  if (hasGroups && new Set(resources.map(labelIdentity)).size !== resources.length) {
    return answers;
  }
  const providers = store.contextSourceProviders();
  const selected: Resource[] = [];
  for (const resource of resources) {
    if ('parts' in resource && resource.kind !== 'noteGroup' && resource.newMemberAccess === null) {
      if (resource.parts.length === 0 || resource.parts.length > 256)
        return answers;
      const parent = providers?.provider(resource.kind);
      const chosen = resource.parts.filter(part => part.selected && !('access' in part.resource && providers?.provider(part.resource.kind) === null));
      if (selected.length + chosen.length > 32 || chosen.length > 0 && (parent == null || !chosen.every(part => {
        const member = providers?.provider(part.resource.kind);
        return part.resource.resourceId === resource.resourceId &&
          ('path' in part.resource || 'attachmentId' in part.resource && part.resource.attachmentId !== null && part.resource.pageIndex === null) &&
          member != null && parent.pluginId === member.pluginId && parent.packageKey === member.packageKey;
      }))) {
        return answers;
      }
      selected.push(...chosen.map(part => part.resource));
    } else if ('attachmentId' in resource || 'path' in resource || eligibleGroup(resource)
      || (!('parts' in resource) && resource.kind !== 'note' && providers?.provider(resource.kind)?.label !== undefined)) {
      selected.push(resource);
    } else if (hasGroups && resource.kind !== 'note' && resource.kind !== 'noteGroup' && !('access' in resource && providers?.provider(resource.kind) === null)) {
      return answers;
    }
  }
  if (selected.length > 32)
    return answers;
  const identities = selected.map(labelIdentity);
  if (new Set(identities).size !== identities.length)
    return answers;
  for (const resource of selected) {
    signal?.throwIfAborted();
    if ('path' in resource && (resource.path.startsWith('/') || resource.path.includes('\\') || resource.path.split('/').some(part => part === '' || part === '.' || part === '..'))) {
      continue;
    }
    const question = 'parts' in resource ? { ...resource, parts: [] } : resource;
    try {
      const value = (await askLabels(store, [question], signal)).get(labelIdentity(question));
      if (value !== undefined)
        answers.set(labelIdentity(resource), value);
    } catch (cause) {
      signal?.throwIfAborted();
      answers.set(labelIdentity(resource), cause instanceof Error ? cause : new Error('Unavailable'));
    }
  }
  return answers;
}
