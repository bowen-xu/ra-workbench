/** Request-local note-target observations (plan 6.5): resolves block-to-page
 * associations and imported member digests/owners through declared
 * `agent.contextSources` read operations before Core enters a SQL transaction.
 * Absence of a declaration leaves Core's original SQL fallback intact. */
import * as sourceAddress from '@research-assistant/agent-core/text-patch/address';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../storage/index.mts';
import {confirmBindingTarget, SessionKindFailure} from '../session-kinds.mts';
import {Error} from './error.mts';
import {RESOURCE_KINDS} from './sources/contracts.mts';

export interface ImportedMemberDescriptor {
  readonly memberId: string;
  readonly contentSha256: string;
  readonly ownerId: string;
}

export type BlockPageAnswers = ReadonlyMap<string, string | null | Error>;
export type ImportedMemberAnswers = ReadonlyMap<string, ImportedMemberDescriptor | null | Error>;
export type AddressRootAnswers = ReadonlyMap<string, boolean | Error>;
export type SourcedPageAnswers = ReadonlyMap<string, boolean | Error>;

export interface NoteTargetObservations {
  readonly blockPages?: BlockPageAnswers | undefined;
  readonly importedMembers?: ImportedMemberAnswers | undefined;
  readonly addressRoots?: AddressRootAnswers | undefined;
  readonly sourcedPages?: SourcedPageAnswers | undefined;
}

export function extractContextBindingTargets(
  records: readonly {readonly input: {readonly context: readonly {readonly resourceId: string; readonly anchor: string | null}[]}}[],
): {readonly blockIds: string[]; readonly pageIds: string[]} {
  const blockIds: string[] = [];
  const pageIds: string[] = [];
  for (const record of records) {
    for (const source of record.input.context) {
      if (source.anchor === null) continue;
      try {
        const parsed = decodeJsonValue(Buffer.from(source.anchor));
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
        const anchor = parsed as Record<string, unknown>;
        if ((typeof anchor.textViewVersion !== 'number' && typeof anchor.textViewVersion !== 'bigint') || typeof anchor.pageId !== 'string') continue;
        if (typeof anchor.readingNoteId === 'string') blockIds.push(source.resourceId);
        else pageIds.push(anchor.pageId);
      } catch {}
    }
  }
  return {blockIds, pageIds};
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

export function extractAddressRoots(paths: readonly string[]): readonly (readonly ['writings' | 'library', string])[] {
  const seen = new Set<string>();
  const roots: (readonly ['writings' | 'library', string])[] = [];
  for (const candidate of paths) {
    if (!candidate.startsWith('source://')) continue;
    try {
      const parts = sourceAddress.parse(candidate);
      const root = parts[0], id = parts[1];
      if ((root === 'writings' || root === 'library') && id !== undefined) {
        const key = `${root}:${id}`;
        if (!seen.has(key)) {
          seen.add(key);
          roots.push([root, id]);
        }
      }
    } catch {}
  }
  return roots;
}

export async function observeAddressRoots(
  store: AppStore,
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<AddressRootAnswers | undefined> {
  const providers = store.contextSourceProviders();
  if (providers === null) return undefined;
  const roots = extractAddressRoots(paths);
  if (roots.length === 0) return undefined;
  const workspacesKind = RESOURCE_KINDS.find(kind => providers.provider(kind)?.directory !== undefined);
  const libraryKind = RESOURCE_KINDS.find(
    kind => providers.provider(kind)?.ownerNotes !== undefined && providers.provider(kind)?.label !== undefined,
  );
  const answers = new Map<string, boolean | Error>();
  for (const [root, id] of roots) {
    const key = `${root}:${id}`;
    if (root === 'writings') {
      const sessionKinds = store.sessionKinds();
      if (workspacesKind === undefined || sessionKinds?.provider(workspacesKind) === null || sessionKinds === null) continue;
      try {
        signal?.throwIfAborted();
        await confirmBindingTarget(sessionKinds, {kind: workspacesKind, resourceId: id});
        answers.set(key, true);
      } catch (cause) {
        signal?.throwIfAborted();
        if (cause instanceof SessionKindFailure && cause.kind === 'unbound') answers.set(key, false);
        else answers.set(key, cause instanceof Error ? cause : new Error('Unavailable', {cause}));
      }
    } else if (libraryKind !== undefined) {
      try {
        signal?.throwIfAborted();
        const answer = await providers.question(libraryKind, 'label', {
          question: 'label',
          resource: {kind: libraryKind, resourceId: id},
        }, signal);
        if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
        const row = answer as Record<string, unknown>;
        if (row.label !== null && typeof row.label !== 'string') throw new Error('Unavailable');
        answers.set(key, typeof row.label === 'string');
      } catch (cause) {
        signal?.throwIfAborted();
        answers.set(key, cause instanceof Error ? cause : new Error('Unavailable', {cause}));
      }
    }
  }
  return answers.size === 0 ? undefined : answers;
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

export async function observeSourcedPages(
  store: AppStore,
  pageIds: readonly string[],
  signal?: AbortSignal,
): Promise<SourcedPageAnswers | undefined> {
  const providers = store.contextSourceProviders();
  if (providers === null || pageIds.length === 0) return undefined;
  const noteOwnerKind = RESOURCE_KINDS.find(kind => providers.provider(kind)?.noteOwners !== undefined);
  if (noteOwnerKind === undefined) return undefined;
  const uniqueIds = [...new Set(pageIds)];
  const answers = new Map<string, boolean | Error>();
  try {
    signal?.throwIfAborted();
    const answer = await providers.question(noteOwnerKind, 'noteOwners', {
      question: 'noteOwners',
      kind: noteOwnerKind,
      noteIds: uniqueIds,
    }, signal);
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
    const row = answer as Record<string, unknown>;
    if (row.kind !== noteOwnerKind || !Array.isArray(row.sourcedNoteIds) || row.sourcedNoteIds.some(id => typeof id !== 'string')) {
      throw new Error('Unavailable');
    }
    const sourced = new Set(row.sourcedNoteIds as string[]);
    for (const id of uniqueIds) answers.set(id, sourced.has(id));
  } catch (cause) {
    signal?.throwIfAborted();
    const failure = cause instanceof Error ? cause : new Error('Unavailable', {cause});
    for (const id of uniqueIds) answers.set(id, failure);
  }
  return answers;
}

export async function observeNoteTargets(
  store: AppStore,
  blockIds: readonly string[],
  memberIds: readonly string[],
  signal?: AbortSignal,
  paths: readonly string[] = [],
  pageIds: readonly string[] = [],
): Promise<NoteTargetObservations | undefined> {
  if (!hasNoteTargetProviders(store) && store.contextSourceProviders() === null) return undefined;
  const blockPages = await observeBlockPages(store, blockIds, signal);
  const importedMembers = await observeImportedMembers(store, memberIds, signal);
  const addressRoots = await observeAddressRoots(store, paths, signal);
  const sourcedPages = await observeSourcedPages(store, pageIds, signal);
  if (blockPages === undefined && importedMembers === undefined && addressRoots === undefined && sourcedPages === undefined) return undefined;
  return {blockPages, importedMembers, addressRoots, sourcedPages};
}
