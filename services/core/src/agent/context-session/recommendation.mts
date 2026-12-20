// Original context_session/recommendation.rs: visible identities only; no body read or authority grant.
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/index.mts';
import type { WorkspaceResourceSource } from '../workspace-resources.mts';
import { Error } from './error.mts';
import { isDirectoryGroup, isFileResource, isGroupResource, isManagedResource, isMetadataResource, isNoteCollectionResource, isPortraitResource, type Selection, type Resource } from './sources.mts';
import { label } from './resource-grants.mts';
import { askLabels, labelIdentity, type LabelAnswers } from './label-questions.mts';
import { observeNoteSourced, observeOwnership, type OwnershipAnswers } from './ownership-questions.mts';
import { recommendNote } from './catalog.mts';

function validate(candidate: Selection): void {
  if (Buffer.byteLength(candidate.label) > 4096)
    throw new Error('InvalidInput');
  const selected = candidate.resource;
  const recommendable = selected.kind === 'note'
    || isDirectoryGroup(selected)
    || isFileResource(selected)
    || (isManagedResource(selected) && selected.kind !== 'structuredObject' && selected.kind !== 'templateCatalog')
    || (!isGroupResource(selected) && !isManagedResource(selected) && !isNoteCollectionResource(selected) && !isMetadataResource(selected) && !isPortraitResource(selected));
  if (!recommendable)
    throw new Error('InvalidInput');
  if ('path' in selected && (selected.path.startsWith('/') || selected.path.includes('\\') || selected.path.split('/').some(part => part === '' || part === '.' || part === '..'))) {
    throw new Error('InvalidInput');
  }
}

function owner(selected: Resource): Resource {
  const kind = isDirectoryGroup(selected)
    ? selected.kind
    : isFileResource(selected)
      ? (selected.kind.endsWith('File') ? selected.kind.slice(0, -4) : selected.kind)
      : `${selected.kind}Group`;
  return {
    kind,
    resourceId: selected.resourceId,
    parts: [],
    groupAccess: 'readWrite',
    newMemberAccess: 'readWrite',
  };
}

export async function resolve(db: Connection, candidate: Selection, writing: WorkspaceResourceSource | null, answers?: LabelAnswers, reading?: boolean, ownership?: OwnershipAnswers): Promise<Selection> {
  validate(candidate);
  const selected = candidate.resource;
  const resolvedLabel = await label(db, selected, writing, answers, ownership);
  if (selected.kind === 'note')
    return recommendNote(db, candidate, reading);
  if (isManagedResource(selected) && selected.kind !== 'structuredObject' && selected.kind !== 'templateCatalog') {
    return { label: resolvedLabel, resource: selected };
  }
  const resource = owner(selected);
  return { label: await label(db, resource, writing, answers, ownership), resource };
}

export async function recommend(store: AppStore, candidate: Selection): Promise<Selection> {
  validate(candidate);
  const selected = candidate.resource;
  const providers = store.contextSourceProviders();
  const source = store.workspaceResourceSource();
  if (selected.kind === 'note') {
    const reading = await observeNoteSourced(store, selected.resourceId);
    const guard = await store.connection();
    try {
      return await resolve(guard.raw, candidate, source, undefined, reading);
    } finally {
      await guard.close();
    }
  }
  if (isManagedResource(selected) && selected.kind !== 'structuredObject' && selected.kind !== 'templateCatalog') {
    if (providers?.provider(selected.kind)?.label === undefined) {
      throw new Error('SourceUnavailable');
    }
    const answers = new Map(await askLabels(store, [selected]));
    if (answers.get(labelIdentity(selected)) === null) {
      throw new Error('SourceUnavailable');
    }
    const guard = await store.connection();
    try {
      return await resolve(guard.raw, candidate, source, answers);
    } finally {
      await guard.close();
    }
  }
  // A partially upgraded package retains the original route and its error order.
  if (providers?.provider(selected.kind)?.label === undefined || providers.provider(owner(selected).kind)?.label === undefined) {
    const guard = await store.connection();
    try {
      return await resolve(guard.raw, candidate, source);
    } finally {
      await guard.close();
    }
  }
  const answers = new Map(await askLabels(store, [selected]));
  // Preserve the first resource's refusal before asking for the enclosing group.
  if (answers.get(labelIdentity(selected)) === null) {
    throw new Error('SourceUnavailable');
  }
  const ownerResource = owner(selected);
  for (const [key, value] of await askLabels(store, [ownerResource])) {
    answers.set(key, value);
  }
  const ownership = await observeOwnership(store, [selected, ownerResource]);
  const guard = await store.connection();
  try {
    return await resolve(guard.raw, candidate, source, answers, undefined, ownership);
  } finally {
    await guard.close();
  }
}
