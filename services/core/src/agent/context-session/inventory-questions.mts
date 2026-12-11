import type { AppStore } from '../../storage/index.mts';
import { Error } from './error.mts';
import { labelIdentity } from './label-questions.mts';
import type { Resource } from './sources/contracts.mts';

export type Inventory = readonly {
  readonly id: string;
  readonly label: string;
}[];
export type InventoryAnswers = ReadonlyMap<string, Inventory | Error>;

export async function observeInventory(store: AppStore, resources: readonly Resource[], signal?: AbortSignal): Promise<InventoryAnswers> {
  const answers = new Map<string, Inventory | Error>();
  if (resources.length > 32)
    return answers;
  const providers = store.contextSourceProviders();
  if (providers === null)
    return answers;
  for (const resource of resources) {
    if (!('parts' in resource) || resource.kind === 'noteGroup' || resource.newMemberAccess === null || providers.provider(resource.kind)?.inventory === undefined) {
      continue;
    }
    const identity = labelIdentity(resource);
    if (answers.has(identity))
      continue;
    try {
      signal?.throwIfAborted();
      const value = await providers.question(resource.kind, 'inventory', {
        question: 'inventory',
        kind: resource.kind,
        resourceId: resource.resourceId,
      }, signal);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('Unavailable');
      }
      const answer = value as Record<string, unknown>;
      if (answer.kind !== resource.kind || answer.resourceId !== resource.resourceId || !Array.isArray(answer.members)) {
        throw new Error('Unavailable');
      }
      if (answer.members.length > 100000)
        throw new Error('Budget');
      const ids = new Set<string>();
      const members = answer.members.map((member: unknown) => {
        if (typeof member !== 'object' || member === null || Array.isArray(member)) {
          throw new Error('Unavailable');
        }
        const row = member as Record<string, unknown>;
        if (typeof row.id !== 'string' || typeof row.label !== 'string' || ids.has(row.id)) {
          throw new Error('Unavailable');
        }
        ids.add(row.id);
        return { id: row.id, label: row.label };
      });
      answers.set(identity, members);
    } catch (cause) {
      signal?.throwIfAborted();
      answers.set(identity, cause instanceof Error ? cause : new Error('Unavailable', { cause }));
    }
  }
  return answers;
}
