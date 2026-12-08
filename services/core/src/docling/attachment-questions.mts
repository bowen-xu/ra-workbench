/** Neutral attachment descriptor observations for Docling preparation and input capture.
 * Resolves attachment ownership, display name, and content SHA-256 through declared
 * `agent.contextSources` read operations outside Core SQL connections. */
import type {ContextSourceProviders} from '../agent/context-session/source-providers.mts';
import {ResourceSerde, type ResourceKind} from '../agent/context-session/sources/contracts.mts';
import type {AppStore} from '../storage/app-store.mts';
import {DoclingError} from './error.mts';

export interface ObservedAttachmentInputRecord {
  readonly ownerId: string;
  readonly displayName: string;
  readonly contentSha256: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function findAttachmentDescriptorKind(providers: ContextSourceProviders | null): ResourceKind | null {
  if (providers === null || ResourceSerde.shape.kind !== 'enum') return null;
  const matches: ResourceKind[] = [];
  for (const variant of ResourceSerde.shape.variants) {
    if (variant.shape.kind !== 'struct' || !('attachmentId' in variant.shape.fields)) continue;
    const kind = variant.name as ResourceKind;
    if (providers.provider(kind)?.descriptor !== undefined) matches.push(kind);
  }
  return matches.length === 1 ? matches[0]! : null;
}

export function hasAttachmentDescriptorProvider(store: AppStore): boolean {
  return findAttachmentDescriptorKind(store.contextSourceProviders()) !== null;
}

export async function observeActivePdfHash(
  store: AppStore,
  ownerId: string,
  memberId: string,
): Promise<string | undefined> {
  const providers = store.contextSourceProviders();
  const kind = findAttachmentDescriptorKind(providers);
  if (providers === null || kind === null) return undefined;
  try {
    const answer = await providers.question(kind, 'descriptor', {
      question: 'descriptor',
      kind,
      resourceId: ownerId,
      memberId,
    });
    if (!isRecord(answer) || answer.kind !== kind || answer.resourceId !== ownerId || answer.memberId !== memberId) {
      throw new Error('attachment descriptor response mismatch');
    }
    if (answer.descriptor === null) {
      throw new DoclingError('Attachment', 'PDF 附件已不可用或不属于当前文献');
    }
    if (
      !isRecord(answer.descriptor)
      || answer.descriptor.memberId !== memberId
      || typeof answer.descriptor.contentSha256 !== 'string'
    ) {
      throw new Error('attachment descriptor payload invalid');
    }
    return answer.descriptor.contentSha256;
  } catch (cause) {
    if (cause instanceof DoclingError) throw cause;
    throw new DoclingError('Database', String(cause), {cause});
  }
}

export async function observeAttachmentInputRecord(
  store: AppStore,
  memberId: string,
): Promise<ObservedAttachmentInputRecord | null | undefined> {
  const providers = store.contextSourceProviders();
  const kind = findAttachmentDescriptorKind(providers);
  if (providers === null || kind === null) return undefined;
  try {
    const answer = await providers.question(kind, 'descriptor', {
      question: 'descriptor',
      kind,
      attachmentRecord: true,
      memberId,
    });
    if (!isRecord(answer) || answer.kind !== kind || answer.memberId !== memberId) {
      throw new Error('attachment record response mismatch');
    }
    if (answer.record === null) return null;
    if (
      !isRecord(answer.record)
      || answer.record.memberId !== memberId
      || typeof answer.record.ownerId !== 'string'
      || typeof answer.record.displayName !== 'string'
      || typeof answer.record.contentSha256 !== 'string'
    ) {
      throw new Error('attachment record payload invalid');
    }
    return {
      ownerId: answer.record.ownerId,
      displayName: answer.record.displayName,
      contentSha256: answer.record.contentSha256,
    };
  } catch (cause) {
    if (cause instanceof DoclingError) throw cause;
    throw new DoclingError('Database', String(cause), {cause});
  }
}
