import {RESOURCE_KINDS} from '../agent/context-session/sources/contracts.mts';
import type {ContextSourceProviders} from '../agent/context-session/source-providers.mts';
import type {AppStore} from '../storage/app-store.mts';

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function findNoteOwnersKind(providers: ContextSourceProviders | null): (typeof RESOURCE_KINDS)[number] | undefined {
  if (providers === null) return undefined;
  return RESOURCE_KINDS.find(candidate => providers.provider(candidate)?.noteOwners !== undefined);
}

export function findDirectoryKind(providers: ContextSourceProviders | null): (typeof RESOURCE_KINDS)[number] | undefined {
  if (providers === null) return undefined;
  return RESOURCE_KINDS.find(candidate => providers.provider(candidate)?.directory !== undefined);
}

export interface ObservedReadingRecord {
  readonly pageId: string;
  readonly noteType: string;
  readonly raw: Readonly<Record<string, unknown>>;
}

export type NoteSessionTargetObservation =
  | {readonly kind: 'page'; readonly isSourced: boolean}
  | {readonly kind: 'reading'; readonly record: ObservedReadingRecord | null};

export type QueueScopeTargetObservation =
  | {readonly kind: 'page'; readonly isSourced: boolean}
  | {readonly kind: 'reading'; readonly pageId: string | null};

export async function observeQueueScopeTargetFromStore(
  store: AppStore,
  target: {readonly kind: 'note' | 'readingNote'; readonly resourceId: string},
): Promise<QueueScopeTargetObservation | undefined> {
  const providers = store.contextSourceProviders();
  if (findNoteOwnersKind(providers) === undefined) return undefined;
  if (target.kind === 'note') {
    const isSourced = await observeNotePageSourced(providers, target.resourceId);
    return isSourced === undefined ? undefined : {kind: 'page', isSourced};
  }
  const observed = await observeReadingBlockPage(providers, target.resourceId);
  return observed === undefined ? undefined : {kind: 'reading', pageId: observed.pageId};
}

export async function observeNotePageSourced(
  providers: ContextSourceProviders | null,
  pageId: string,
): Promise<boolean | undefined> {
  const ownerKind = findNoteOwnersKind(providers);
  if (providers === null || ownerKind === undefined) return undefined;
  const answer = await providers.question(ownerKind, 'noteOwners', {
    question: 'noteOwners',
    kind: ownerKind,
    noteId: pageId,
  });
  if (!isRecord(answer) || !Array.isArray(answer.ownerIds)) {
    throw new Error('Invalid noteOwners response');
  }
  return answer.ownerIds.length > 0;
}

export async function observeReadingBlockPage(
  providers: ContextSourceProviders | null,
  blockId: string,
): Promise<{readonly pageId: string | null} | undefined> {
  const ownerKind = findNoteOwnersKind(providers);
  if (providers === null || ownerKind === undefined) return undefined;
  const answer = await providers.question(ownerKind, 'noteOwners', {
    question: 'noteOwners',
    kind: ownerKind,
    blockId,
  });
  if (!isRecord(answer) || (answer.pageId !== null && typeof answer.pageId !== 'string')) {
    throw new Error('Invalid noteOwners blockId response');
  }
  return {pageId: answer.pageId};
}

export async function observeReadingNoteRecord(
  providers: ContextSourceProviders | null,
  blockId: string,
): Promise<{readonly record: ObservedReadingRecord | null} | undefined> {
  const ownerKind = findNoteOwnersKind(providers);
  if (providers === null || ownerKind === undefined) return undefined;
  const answer = await providers.question(ownerKind, 'noteOwners', {
    question: 'noteOwners',
    kind: ownerKind,
    blockId,
    readingSource: true,
  });
  if (!isRecord(answer)) throw new Error('Invalid readingSource response');
  if (answer.readingSource === null) return {record: null};
  if (!isRecord(answer.readingSource) || typeof answer.readingSource.pageId !== 'string' || typeof answer.readingSource.noteType !== 'string') {
    throw new Error('Invalid readingSource record');
  }
  return {
    record: {
      pageId: answer.readingSource.pageId,
      noteType: answer.readingSource.noteType,
      raw: answer.readingSource,
    },
  };
}

export async function observeNoteSessionTargetFromStore(
  store: AppStore,
  target: {readonly kind: 'page' | 'reading'; readonly id: string},
): Promise<NoteSessionTargetObservation | undefined> {
  const providers = store.contextSourceProviders();
  if (findNoteOwnersKind(providers) === undefined) return undefined;
  if (target.kind === 'page') {
    const isSourced = await observeNotePageSourced(providers, target.id);
    return isSourced === undefined ? undefined : {kind: 'page', isSourced};
  }
  const observed = await observeReadingNoteRecord(providers, target.id);
  return observed === undefined ? undefined : {kind: 'reading', record: observed.record};
}
