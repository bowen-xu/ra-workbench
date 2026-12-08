/** Request-local ownership observations (plan 6.5): answers member-owner and
 * note-owner questions through declared `agent.contextSources` read operations
 * before Core enters the preparation transaction. Absence of a declaration
 * leaves Core's fallback intact. */
import type {AppStore} from '../../storage/index.mts';
import {Error} from './error.mts';
import type {Resource} from './sources/contracts.mts';

export type MemberOwnerAnswers = ReadonlyMap<string, boolean | Error>;
export type NoteOwnerAnswers = ReadonlyMap<string, readonly string[] | Error>;
export interface OwnershipAnswers {
  readonly memberOwners?: MemberOwnerAnswers;
  readonly noteOwners?: NoteOwnerAnswers;
}

export function memberOwnerKey(kind: string, resourceId: string, memberId: string): string {
  return `${kind}:${resourceId}:${memberId}`;
}
export function noteOwnerKey(kind: string, noteId: string): string {
  return `${kind}:${noteId}`;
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
  const topNoteIds = new Set<string>(extraNoteIds);
  for (const resource of resources) {
    if (resource.kind === 'note') topNoteIds.add(resource.resourceId);
  }
  for (const resource of resources) {
    if (!('parts' in resource) || resource.kind === 'noteGroup') continue;
    const provider = providers.provider(resource.kind);
    if (provider === null) continue;
    if (provider.memberOwner !== undefined) {
      for (const part of resource.parts) {
        if (!('attachmentId' in part.resource) || part.resource.attachmentId === null || part.resource.pageIndex !== null) continue;
        const memberId = part.resource.attachmentId;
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
      for (const noteId of noteIds) {
        const key = noteOwnerKey(resource.kind, noteId);
        if (noteOwners.has(key)) continue;
        try {
          signal?.throwIfAborted();
          const answer = await providers.question(resource.kind, 'noteOwners', {
            question: 'noteOwners', kind: resource.kind, noteId,
          }, signal);
          if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
          const row = answer as Record<string, unknown>;
          if (row.kind !== resource.kind || row.noteId !== noteId || !Array.isArray(row.ownerIds) || !row.ownerIds.every(item => typeof item === 'string')) {
            throw new Error('Unavailable');
          }
          noteOwners.set(key, [...row.ownerIds]);
        } catch (cause) {
          signal?.throwIfAborted();
          noteOwners.set(key, cause instanceof Error ? cause : new Error('Unavailable', {cause}));
        }
      }
    }
  }
  return {
    ...(memberOwners.size > 0 ? {memberOwners} : {}),
    ...(noteOwners.size > 0 ? {noteOwners} : {}),
  };
}
