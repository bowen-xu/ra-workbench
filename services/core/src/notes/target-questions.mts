import {RESOURCE_KINDS} from '../agent/context-session/sources/contracts.mts';
import {confirmBindingTarget, SessionKindFailure} from '../agent/session-kinds.mts';
import type {AppStore} from '../storage/app-store.mts';
import {NotesError} from './error.mts';

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function hasExternalTargetProviders(store: AppStore): boolean {
  return store.contextSourceProviders() !== null || store.sessionKinds() !== null;
}

async function observeSingleTarget(store: AppStore, kind: string, id: string): Promise<boolean | undefined> {
  if (kind === 'note_page') return undefined;
  const sessionKinds = store.sessionKinds();
  if (sessionKinds !== null && sessionKinds.provider(kind) != null) {
    if (id !== id.trim()) return false;
    try {
      return await confirmBindingTarget(sessionKinds, {kind, resourceId: id});
    } catch (cause) {
      if (cause instanceof SessionKindFailure && cause.kind === 'unbound') return false;
      throw new NotesError('Storage', cause instanceof Error ? cause.message : String(cause));
    }
  }
  const providers = store.contextSourceProviders();
  if (providers === null) return undefined;
  if (kind === 'reading_note') {
    const ownerKind = RESOURCE_KINDS.find(candidate => providers.provider(candidate)?.noteOwners !== undefined);
    if (ownerKind === undefined) return undefined;
    try {
      const byBlock = await providers.question(ownerKind, 'noteOwners', {question: 'noteOwners', kind: ownerKind, blockId: id});
      if (isRecord(byBlock) && typeof byBlock.pageId === 'string') return true;
      const byNote = await providers.question(ownerKind, 'noteOwners', {question: 'noteOwners', kind: ownerKind, noteId: id});
      return isRecord(byNote) && Array.isArray(byNote.ownerIds) && byNote.ownerIds.length > 0;
    } catch (cause) {
      throw new NotesError('Storage', cause instanceof Error ? cause.message : String(cause));
    }
  }
  if (kind === 'claim') {
    const descriptorKind = RESOURCE_KINDS.find(candidate => providers.provider(candidate)?.descriptor !== undefined);
    if (descriptorKind === undefined) return undefined;
    try {
      const answer = await providers.question(descriptorKind, 'descriptor', {question: 'descriptor', kind: descriptorKind, claimId: id});
      if (!isRecord(answer) || typeof answer.exists !== 'boolean') {
        throw new NotesError('Storage', '目标存在性响应无效');
      }
      return answer.exists;
    } catch (cause) {
      if (cause instanceof NotesError) throw cause;
      throw new NotesError('Storage', cause instanceof Error ? cause.message : String(cause));
    }
  }
  return undefined;
}

export async function observeNoteLinkTargets(
  store: AppStore,
  targets: readonly (readonly [string, string])[],
): Promise<ReadonlyMap<string, boolean> | undefined> {
  if (!hasExternalTargetProviders(store) || targets.length === 0) return undefined;
  const observed = new Map<string, boolean>();
  for (const [kind, id] of targets) {
    const key = `${kind}:${id}`;
    if (observed.has(key)) continue;
    const exists = await observeSingleTarget(store, kind, id);
    if (exists !== undefined) observed.set(key, exists);
  }
  return observed.size > 0 ? observed : undefined;
}

export async function observeNoteOwnerTitle(
  store: AppStore,
  resourceId: string,
): Promise<{readonly title: string | null} | null> {
  const providers = store.contextSourceProviders();
  if (providers === null) return null;
  const ownerKind = RESOURCE_KINDS.find(candidate => {
    const provider = providers.provider(candidate);
    return provider?.ownerNotes !== undefined && provider.label !== undefined;
  });
  if (ownerKind === undefined) return null;
  if (resourceId !== resourceId.trim()) return {title: null};
  try {
    const answer = await providers.question(ownerKind, 'label', {
      question: 'label',
      resource: {kind: ownerKind, resourceId},
    });
    if (!isRecord(answer) || (answer.label !== null && typeof answer.label !== 'string')) {
      throw new NotesError('Storage', '来源标题响应无效');
    }
    return {title: answer.label};
  } catch (cause) {
    if (cause instanceof NotesError) throw cause;
    throw new NotesError('Storage', cause instanceof Error ? cause.message : String(cause));
  }
}
