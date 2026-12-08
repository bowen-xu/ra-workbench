/** Request-local descriptor observations (plan 6.5): resolves a content-object
 * source's active member id, content digest, and display title through declared
 * `agent.contextSources` read operations before Core enters a SQL connection. */
import {rustTrim} from '@research-assistant/agent-core/primitives';
import type {AppStore} from '../../storage/index.mts';
import {Error} from './error.mts';
import {RESOURCE_KINDS, type Resource} from './sources/contracts.mts';

export interface SourceDescriptor {
  readonly memberId: string;
  readonly contentSha256: string;
  readonly title: string;
}

export type DescriptorAnswer = SourceDescriptor | null | Error;
export type DescriptorAnswers = ReadonlyMap<string, DescriptorAnswer>;

export function descriptorKey(kind: string, resourceId: string, memberId: string | null): string {
  return `${kind}:${resourceId}:${memberId ?? ''}`;
}

export function hasDescriptorProvider(store: AppStore): boolean {
  const providers = store.contextSourceProviders();
  return providers !== null && RESOURCE_KINDS.some(kind => providers.provider(kind)?.descriptor !== undefined);
}

export async function observeDescriptors(
  store: AppStore,
  resources: readonly Resource[],
  signal?: AbortSignal,
): Promise<DescriptorAnswers | undefined> {
  const providers = store.contextSourceProviders();
  if (providers === null) return undefined;
  const answers = new Map<string, DescriptorAnswer>();
  let declared = false;
  for (const resource of resources) {
    if (providers.provider(resource.kind)?.descriptor === undefined) continue;
    declared = true;
    if (rustTrim(resource.resourceId) === '' || Buffer.byteLength(resource.resourceId) > 1024) continue;
    const memberId = 'attachmentId' in resource ? resource.attachmentId : 'path' in resource ? resource.path : null;
    const key = descriptorKey(resource.kind, resource.resourceId, memberId);
    if (answers.has(key)) continue;
    try {
      signal?.throwIfAborted();
      const answer = await providers.question(resource.kind, 'descriptor', {
        question: 'descriptor',
        kind: resource.kind,
        resourceId: resource.resourceId,
        memberId,
      }, signal);
      if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
      const row = answer as Record<string, unknown>;
      if (row.kind !== resource.kind || row.resourceId !== resource.resourceId || (row.memberId ?? null) !== memberId) {
        throw new Error('Unavailable');
      }
      if (row.descriptor === null) {
        answers.set(key, null);
        continue;
      }
      if (typeof row.descriptor !== 'object' || Array.isArray(row.descriptor)) throw new Error('Unavailable');
      const descriptor = row.descriptor as Record<string, unknown>;
      if (typeof descriptor.memberId !== 'string' || typeof descriptor.contentSha256 !== 'string' || typeof descriptor.title !== 'string') {
        throw new Error('Unavailable');
      }
      answers.set(key, {
        memberId: descriptor.memberId,
        contentSha256: descriptor.contentSha256,
        title: descriptor.title,
      });
    } catch (cause) {
      signal?.throwIfAborted();
      answers.set(key, cause instanceof Error ? cause : new Error('Unavailable', {cause}));
    }
  }
  return declared ? answers : undefined;
}
