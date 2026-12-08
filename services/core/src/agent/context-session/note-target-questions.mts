/** Request-local note-target observations (plan 6.5): resolves block-to-page
 * associations and imported member digests/owners through declared
 * `agent.contextSources` read operations before Core enters a SQL transaction.
 * Absence of a declaration leaves Core's original SQL fallback intact. */
import * as sourceAddress from '@research-assistant/agent-core/text-patch/address';
import type {AppStore} from '../../storage/index.mts';
import {Error} from './error.mts';
import {RESOURCE_KINDS} from './sources/contracts.mts';

export interface ImportedMemberDescriptor {
  readonly memberId: string;
  readonly contentSha256: string;
  readonly ownerId: string;
}

export type BlockPageAnswers = ReadonlyMap<string, string | null | Error>;
export type ImportedMemberAnswers = ReadonlyMap<string, ImportedMemberDescriptor | null | Error>;

export interface NoteTargetObservations {
  readonly blockPages?: BlockPageAnswers | undefined;
  readonly importedMembers?: ImportedMemberAnswers | undefined;
}

export function extractNoteAddressIds(paths: readonly string[]): string[] {
  const ids: string[] = [];
  for (const candidate of paths) {
    if (!candidate.startsWith('source://')) continue;
    try {
      const parts = sourceAddress.parse(candidate);
      if (parts[0] === 'notes' && parts[1] !== undefined) ids.push(parts[1]);
    } catch {}
  }
  return ids;
}

export function hasNoteTargetProviders(store: AppStore): boolean {
  const providers = store.contextSourceProviders();
  return providers !== null && RESOURCE_KINDS.some(
    kind => providers.provider(kind)?.noteOwners !== undefined || providers.provider(kind)?.descriptor !== undefined,
  );
}

export async function observeBlockPages(
  store: AppStore,
  blockIds: readonly string[],
  signal?: AbortSignal,
): Promise<BlockPageAnswers | undefined> {
  const providers = store.contextSourceProviders();
  if (providers === null || blockIds.length === 0) return undefined;
  const noteOwnerKind = RESOURCE_KINDS.find(kind => providers.provider(kind)?.noteOwners !== undefined);
  if (noteOwnerKind === undefined) return undefined;
  const answers = new Map<string, string | null | Error>();
  for (const blockId of new Set(blockIds)) {
    try {
      signal?.throwIfAborted();
      const answer = await providers.question(noteOwnerKind, 'noteOwners', {
        question: 'noteOwners',
        kind: noteOwnerKind,
        blockId,
      }, signal);
      if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
      const row = answer as Record<string, unknown>;
      if (row.kind !== noteOwnerKind || row.blockId !== blockId || (row.pageId !== null && typeof row.pageId !== 'string')) {
        throw new Error('Unavailable');
      }
      answers.set(blockId, row.pageId as string | null);
    } catch (cause) {
      signal?.throwIfAborted();
      answers.set(blockId, cause instanceof Error ? cause : new Error('Unavailable', {cause}));
    }
  }
  return answers;
}

export async function observeImportedMembers(
  store: AppStore,
  memberIds: readonly string[],
  signal?: AbortSignal,
): Promise<ImportedMemberAnswers | undefined> {
  const providers = store.contextSourceProviders();
  if (providers === null || memberIds.length === 0) return undefined;
  const descriptorKind = RESOURCE_KINDS.find(kind => providers.provider(kind)?.descriptor !== undefined);
  if (descriptorKind === undefined) return undefined;
  const answers = new Map<string, ImportedMemberDescriptor | null | Error>();
  for (const memberId of new Set(memberIds)) {
    try {
      signal?.throwIfAborted();
      const answer = await providers.question(descriptorKind, 'descriptor', {
        question: 'descriptor',
        kind: descriptorKind,
        resourceId: null,
        memberId,
      }, signal);
      if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
      const row = answer as Record<string, unknown>;
      if (row.kind !== descriptorKind || row.resourceId !== null || row.memberId !== memberId) {
        throw new Error('Unavailable');
      }
      if (row.descriptor === null) {
        answers.set(memberId, null);
        continue;
      }
      if (typeof row.descriptor !== 'object' || Array.isArray(row.descriptor)) throw new Error('Unavailable');
      const descriptor = row.descriptor as Record<string, unknown>;
      if (
        typeof descriptor.memberId !== 'string'
        || typeof descriptor.contentSha256 !== 'string'
        || typeof descriptor.ownerId !== 'string'
      ) {
        throw new Error('Unavailable');
      }
      answers.set(memberId, {
        memberId: descriptor.memberId,
        contentSha256: descriptor.contentSha256,
        ownerId: descriptor.ownerId,
      });
    } catch (cause) {
      signal?.throwIfAborted();
      answers.set(memberId, cause instanceof Error ? cause : new Error('Unavailable', {cause}));
    }
  }
  return answers;
}

export async function observeNoteTargets(
  store: AppStore,
  blockIds: readonly string[],
  memberIds: readonly string[],
  signal?: AbortSignal,
): Promise<NoteTargetObservations | undefined> {
  if (!hasNoteTargetProviders(store)) return undefined;
  const blockPages = await observeBlockPages(store, blockIds, signal);
  const importedMembers = await observeImportedMembers(store, memberIds, signal);
  if (blockPages === undefined && importedMembers === undefined) return undefined;
  return {blockPages, importedMembers};
}
