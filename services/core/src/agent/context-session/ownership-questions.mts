/** Request-local ownership observations (plan 6.5): answers member-owner and
 * note-owner questions through declared `agent.contextSources` read operations
 * before Core enters the preparation or configuration transaction. Absence of a
 * declaration leaves Core's fallback intact. */
import type {AppStore} from '../../storage/index.mts';
import {Error} from './error.mts';
import type {Resource} from './sources/contracts.mts';

export type MemberOwnerAnswers = ReadonlyMap<string, boolean | Error>;
export type NoteOwnerAnswers = ReadonlyMap<string, readonly string[] | Error>;
export type OwnerNotesAnswers = ReadonlyMap<string, readonly string[] | Error>;
export interface OwnershipAnswers {
  readonly memberOwners?: MemberOwnerAnswers;
  readonly noteOwners?: NoteOwnerAnswers;
  readonly ownerNotes?: OwnerNotesAnswers;
  readonly providedKinds?: ReadonlySet<string>;
}

export function memberOwnerKey(kind: string, resourceId: string, memberId: string): string {
  return `${kind}:${resourceId}:${memberId}`;
}
export function noteOwnerKey(kind: string, noteId: string): string {
  return `${kind}:${noteId}`;
}
export function ownerNotesKey(kind: string, resourceId: string): string {
  return `${kind}:${resourceId}`;
}

export async function observeNoteSourced(store: AppStore, noteId: string, signal?: AbortSignal): Promise<boolean | undefined> {
  const providers = store.contextSourceProviders();
  if (providers === null) return undefined;
  const declaring = providers.kinds().filter(kind => providers.provider(kind)?.noteOwners !== undefined);
  if (declaring.length === 0) return undefined;
  for (const kind of declaring) {
    signal?.throwIfAborted();
    let answer: unknown;
    try {
      answer = await providers.question(kind, 'noteOwners', {question: 'noteOwners', kind, noteId}, signal);
    } catch (cause) {
      signal?.throwIfAborted();
      throw new Error('Unavailable', {cause});
    }
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
    const row = answer as Record<string, unknown>;
    if (row.kind !== kind || row.noteId !== noteId || !Array.isArray(row.ownerIds) || !row.ownerIds.every(item => typeof item === 'string')) {
      throw new Error('Unavailable');
    }
    if (row.ownerIds.length > 0) return true;
  }
  return false;
}

export async function observeOwnership(
  store: AppStore,
  resources: readonly Resource[],
  extraNoteIds: readonly string[] = [],
  signal?: AbortSignal,
): Promise<OwnershipAnswers> {
  const providers = store.contextSourceProviders();
  if (providers === null || resources.length > 32) return {};
  const memberOwners = new Map<string, boolean | Error>();
  const noteOwners = new Map<string, readonly string[] | Error>();
  const ownerNotes = new Map<string, readonly string[] | Error>();
  const providedKinds = new Set<string>();
  for (const kind of providers.kinds()) {
    if (providers.provider(kind)?.memberOwner !== undefined) providedKinds.add(kind);
  }
  const topNoteIds = new Set<string>(extraNoteIds);
  for (const resource of resources) {
    if (resource.kind === 'note') topNoteIds.add(resource.resourceId);
  }
  const fallbackNoteKind = providers.kinds().find(kind => providers.provider(kind)?.noteOwners !== undefined);
  const fallbackOwnerNotesKind = providers.kinds().find(kind => providers.provider(kind)?.ownerNotes !== undefined);
  const askNote = async (kind: string, noteId: string): Promise<void> => {
    const key = noteOwnerKey(kind, noteId);
    if (noteOwners.has(key)) return;
    try {
      signal?.throwIfAborted();
      const answer = await providers.question(kind, 'noteOwners', {question: 'noteOwners', kind, noteId}, signal);
      if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
      const row = answer as Record<string, unknown>;
      if (row.kind !== kind || row.noteId !== noteId || !Array.isArray(row.ownerIds) || !row.ownerIds.every(item => typeof item === 'string')) {
        throw new Error('Unavailable');
      }
      noteOwners.set(key, [...row.ownerIds]);
    } catch (cause) {
      signal?.throwIfAborted();
      noteOwners.set(key, cause instanceof Error ? cause : new Error('Unavailable', {cause}));
    }
  };
  const askOwnerNotes = async (kind: string, resourceId: string): Promise<void> => {
    const key = ownerNotesKey(kind, resourceId);
    if (ownerNotes.has(key)) return;
    try {
      signal?.throwIfAborted();
      const answer = await providers.question(kind, 'ownerNotes', {question: 'ownerNotes', kind, resourceId}, signal);
      if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
      const row = answer as Record<string, unknown>;
      if (row.kind !== kind || row.resourceId !== resourceId || !Array.isArray(row.noteIds) || !row.noteIds.every(item => typeof item === 'string')) {
        throw new Error('Unavailable');
      }
      ownerNotes.set(key, [...row.noteIds]);
    } catch (cause) {
      signal?.throwIfAborted();
      ownerNotes.set(key, cause instanceof Error ? cause : new Error('Unavailable', {cause}));
    }
  };
  for (const resource of resources) {
    if ('excludedNoteIds' in resource) {
      if (fallbackNoteKind !== undefined) {
        const targetKind = providers.provider(resource.kind)?.noteOwners !== undefined ? resource.kind : fallbackNoteKind;
        for (const noteId of [...topNoteIds, ...resource.excludedNoteIds]) await askNote(targetKind, noteId);
      }
      if (fallbackOwnerNotesKind !== undefined) {
        const targetOwnerKind = providers.provider(resource.kind)?.ownerNotes !== undefined ? resource.kind : fallbackOwnerNotesKind;
        await askOwnerNotes(targetOwnerKind, resource.resourceId);
      }
      continue;
    }
    if (!('parts' in resource) || resource.kind === 'noteGroup') continue;
    const provider = providers.provider(resource.kind);
    if (provider === null) continue;
    if (provider.memberOwner !== undefined) {
      providedKinds.add(resource.kind);
      for (const part of resource.parts) {
        const memberId = 'attachmentId' in part.resource && part.resource.attachmentId !== null && part.resource.pageIndex === null
          ? part.resource.attachmentId
          : 'path' in part.resource ? part.resource.path : null;
        if (memberId === null) continue;
        const key = memberOwnerKey(resource.kind, resource.resourceId, memberId);
        if (memberOwners.has(key)) continue;
        try {
          signal?.throwIfAborted();
          const answer = await providers.question(resource.kind, 'memberOwner', {
            question: 'memberOwner', kind: resource.kind, resourceId: resource.resourceId, memberId,
          }, signal);
          if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
          const row = answer as Record<string, unknown>;
          if (row.kind !== resource.kind || row.resourceId !== resource.resourceId || row.memberId !== memberId || typeof row.allowed !== 'boolean') {
            throw new Error('Unavailable');
          }
          memberOwners.set(key, row.allowed);
        } catch (cause) {
          signal?.throwIfAborted();
          memberOwners.set(key, cause instanceof Error ? cause : new Error('Unavailable', {cause}));
        }
      }
    }
    if (provider.noteOwners !== undefined) {
      const noteIds = new Set<string>(topNoteIds);
      for (const part of resource.parts) {
        if (part.resource.kind === 'note') noteIds.add(part.resource.resourceId);
        else if ('excludedNoteIds' in part.resource) {
          for (const excluded of part.resource.excludedNoteIds) noteIds.add(excluded);
        }
      }
      for (const noteId of noteIds) await askNote(resource.kind, noteId);
    }
    if (provider.ownerNotes !== undefined) {
      await askOwnerNotes(resource.kind, resource.resourceId);
    }
  }
  return {
    ...(memberOwners.size > 0 ? {memberOwners} : {}),
    ...(noteOwners.size > 0 ? {noteOwners} : {}),
    ...(ownerNotes.size > 0 ? {ownerNotes} : {}),
    ...(providedKinds.size > 0 ? {providedKinds} : {}),
  };
}

/** Checks whether candidate relative paths belong to directory group `scope`
 * via the declared `memberOwner` context source question. Callers MUST invoke
 * this before acquiring any SQLite connection/transaction guard. */
export async function observeDirectoryMemberOwners(
  store: AppStore,
  scope: Resource,
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<OwnershipAnswers | undefined> {
  if (!('parts' in scope) || scope.kind === 'noteGroup' || scope.kind.endsWith('Group')) {
    return undefined;
  }
  const providers = store.contextSourceProviders();
  if (providers === null || providers.provider(scope.kind)?.memberOwner === undefined) {
    return undefined;
  }
  const memberOwners = new Map<string, boolean | Error>();
  const seen = new Set<string>();
  for (const memberId of paths) {
    if (memberId === '' || seen.has(memberId)) continue;
    seen.add(memberId);
    if (scope.parts.some(part => 'path' in part.resource && part.resource.path === memberId)) continue;
    const key = memberOwnerKey(scope.kind, scope.resourceId, memberId);
    try {
      signal?.throwIfAborted();
      const answer = await providers.question(scope.kind, 'memberOwner', {
        question: 'memberOwner',
        kind: scope.kind,
        resourceId: scope.resourceId,
        memberId,
      }, signal);
      if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
      const row = answer as Record<string, unknown>;
      if (row.kind !== scope.kind || row.resourceId !== scope.resourceId || row.memberId !== memberId || typeof row.allowed !== 'boolean') {
        throw new Error('Unavailable');
      }
      memberOwners.set(key, row.allowed);
    } catch (cause) {
      signal?.throwIfAborted();
      memberOwners.set(key, cause instanceof Error ? cause : new Error('Unavailable', {cause}));
    }
  }
  return {
    ...(memberOwners.size > 0 ? {memberOwners} : {}),
    providedKinds: new Set([scope.kind]),
  };
}
