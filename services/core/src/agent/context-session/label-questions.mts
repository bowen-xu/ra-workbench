/** Request-local label observations (plan 6.5). Ask before the caller takes a
 * connection: the provider's operation needs that same SQL owner. Absence of a
 * declaration is different from a provider confirming that the resource is gone. */
import {decodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../storage/index.mts';
import {Error} from './error.mts';
import {ResourceSerde, type Resource} from './sources/contracts.mts';

export type LabelAnswer = string | null | Error;
export type LabelAnswers = ReadonlyMap<string, LabelAnswer>;
export function labelIdentity(resource: Resource): string {return Buffer.from(ResourceSerde.encode(resource)).toString();}

export async function askLabels(store: AppStore, resources: readonly Resource[], signal?: AbortSignal): Promise<LabelAnswers> {
  const answers = new Map<string, string | null>(), providers = store.contextSourceProviders();
  if (providers === null) return answers;
  for (const resource of resources) {
    signal?.throwIfAborted();
    if (providers.provider(resource.kind)?.label === undefined) continue;
    const key = labelIdentity(resource);
    if (answers.has(key)) continue;
    let answer: unknown;
    try {answer = await providers.question(resource.kind, 'label', {question: 'label', resource: decodeJsonValue(ResourceSerde.encode(resource))}, signal);}
    catch (cause) {signal?.throwIfAborted(); throw new Error('Unavailable', {cause});}
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
    const row = answer as Record<string, unknown>;
    let identity: string;
    try {identity = labelIdentity(ResourceSerde.decode(encodeCanonicalJsonValue(row.resource as JsonValue)));}
    catch (cause) {throw new Error('Unavailable', {cause});}
    if (identity !== key || row.label !== null && typeof row.label !== 'string') throw new Error('Unavailable');
    answers.set(key, row.label as string | null);
  }
  return answers;
}

export async function observePreparationLabels(store: AppStore, resources: readonly Resource[], signal?: AbortSignal): Promise<LabelAnswers> {
  const answers = new Map<string, LabelAnswer>();
  if (resources.length > 32) return answers;
  const eligibleGroup = (resource: Resource): boolean => 'parts' in resource && resource.kind !== 'noteGroup' && resource.newMemberAccess !== null;
  const hasGroups = resources.some(resource => 'parts' in resource);
  const only = resources.length === 1 ? resources[0] : undefined;
  const fixed = only !== undefined && 'parts' in only && only.kind !== 'noteGroup' && only.newMemberAccess === null && only.parts.length > 0 && only.parts.length <= 32 ? only : undefined;
  const providers = store.contextSourceProviders(), parentProvider = fixed === undefined ? null : providers?.provider(fixed.kind);
  const fixedMembers = fixed !== undefined && parentProvider != null && fixed.parts.every(part => {
    const memberProvider = providers?.provider(part.resource.kind);
    return part.selected && part.access === 'readOnly' && part.resource.resourceId === fixed.resourceId &&
      ('path' in part.resource || 'attachmentId' in part.resource && part.resource.attachmentId !== null && part.resource.pageIndex === null) &&
      memberProvider != null && parentProvider.pluginId === memberProvider.pluginId && parentProvider.packageKey === memberProvider.packageKey;
  }) ? fixed.parts.map(part => part.resource) : undefined;
  if (hasGroups && fixedMembers === undefined && !resources.every(resource => eligibleGroup(resource) || 'attachmentId' in resource || 'path' in resource || resource.kind === 'note' || resource.kind === 'noteGroup')) return answers;
  const selected = fixedMembers ?? resources.filter(resource => 'attachmentId' in resource || 'path' in resource || eligibleGroup(resource));
  const identities = (fixedMembers ?? (hasGroups ? resources : selected)).map(labelIdentity);
  if (new Set(identities).size !== identities.length) return answers;
  for (const resource of selected) {
    signal?.throwIfAborted();
    if ('path' in resource && (resource.path.startsWith('/') || resource.path.includes('\\') || resource.path.split('/').some(part => part === '' || part === '.' || part === '..'))) continue;
    const question = 'parts' in resource ? {...resource, parts: []} : resource;
    try {
      const value = (await askLabels(store, [question], signal)).get(labelIdentity(question));
      if (value !== undefined) answers.set(labelIdentity(resource), value);
    }
    catch (cause) {signal?.throwIfAborted(); answers.set(labelIdentity(resource), cause instanceof Error ? cause : new Error('Unavailable'));}
  }
  return answers;
}
