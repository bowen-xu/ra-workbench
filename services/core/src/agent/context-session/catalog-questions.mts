/** Request-local catalog group search observations (plan 6.5): asks group-level
 * `search`, batch `ownerNotes`, and batch `noteOwners` questions declared on
 * `agent.contextSources` before Core takes its SQL connection for catalog search.
 * Absence of a group `search` declaration preserves Core's existing fallback. */
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../storage/index.mts';
import {Error} from './error.mts';
import {ownerNotesKey, type OwnershipAnswers} from './ownership-questions.mts';
import {RESOURCE_KINDS, ResourceSerde, SelectionSerde, type ResourceKind, type Selection} from './sources/contracts.mts';

const LIMIT = 60;
const NOTE_PAGE_BATCH = 128;

const CATALOG_GROUP_KINDS: readonly ResourceKind[] = Object.freeze(
  ResourceSerde.shape.kind === 'enum'
    ? ResourceSerde.shape.variants
      .filter(variant => variant.name !== 'noteGroup' && variant.shape.kind === 'struct' && Object.hasOwn(variant.shape.fields, 'parts'))
      .map(variant => variant.name as ResourceKind)
    : [],
);

export interface CatalogSearchAnswers {
  readonly primaryKind?: ResourceKind;
  readonly primaryGroups?: readonly Selection[];
  readonly directoryGroups?: readonly Selection[];
  readonly ownership?: OwnershipAnswers;
  readonly independentNotes?: readonly (readonly [string, string])[];
}

function decodeCandidates(answer: unknown, kind: ResourceKind): Selection[] {
  const list = typeof answer === 'object' && answer !== null && !Array.isArray(answer)
    ? (answer as {candidates?: unknown}).candidates
    : undefined;
  if (!Array.isArray(list)) throw new Error('Unavailable');
  return list.slice(0, LIMIT).map(item => {
    const selection = SelectionSerde.decode(encodeCanonicalJsonValue(item as JsonValue));
    if (selection.resource.kind !== kind) throw new Error('Unavailable');
    return selection;
  });
}

async function collectIndependentNotes(
  store: AppStore,
  noteOwnerKind: ResourceKind,
  query: string,
): Promise<readonly (readonly [string, string])[]> {
  const providers = store.contextSourceProviders();
  if (providers === null) return [];
  const collected: [string, string][] = [];
  let offset = 0;
  while (collected.length < LIMIT) {
    let rows: readonly Record<string, unknown>[];
    const guard = await store.connection();
    try {
      rows = await guard.raw.all(
        "select id,title from note_pages where status='active' and instr(lower(title),lower(?1))>0 order by updated_at desc,id limit ?2 offset ?3",
        [query, NOTE_PAGE_BATCH, offset],
      );
    } catch {
      throw new Error('Unavailable');
    } finally {
      await guard.close();
    }
    if (rows.length === 0) break;
    const pairs = rows.map(row => {
      if (typeof row.id !== 'string' || typeof row.title !== 'string') throw new Error('Unavailable');
      return [row.id, row.title] as const;
    });
    let answer: unknown;
    try {
      answer = await providers.question(noteOwnerKind, 'noteOwners', {
        question: 'noteOwners',
        kind: noteOwnerKind,
        noteIds: pairs.map(([id]) => id),
      });
    } catch {
      throw new Error('Unavailable');
    }
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
    const record = answer as Record<string, unknown>;
    if (
      record.kind !== noteOwnerKind
      || !Array.isArray(record.sourcedNoteIds)
      || !record.sourcedNoteIds.every(item => typeof item === 'string')
    ) {
      throw new Error('Unavailable');
    }
    const sourced = new Set<string>(record.sourcedNoteIds);
    for (const [id, title] of pairs) {
      if (!sourced.has(id)) {
        collected.push([id, title]);
        if (collected.length >= LIMIT) break;
      }
    }
    if (rows.length < NOTE_PAGE_BATCH) break;
    offset += NOTE_PAGE_BATCH;
  }
  return collected;
}

export async function askCatalogSearch(store: AppStore, query: string): Promise<CatalogSearchAnswers | undefined> {
  const providers = store.contextSourceProviders();
  if (providers === null) return undefined;
  const primaryKind = CATALOG_GROUP_KINDS[0];
  const directoryKind = CATALOG_GROUP_KINDS[1];
  const hasPrimary = primaryKind !== undefined && providers.provider(primaryKind)?.search !== undefined;
  const hasDirectory = directoryKind !== undefined && providers.provider(directoryKind)?.search !== undefined;
  if (!hasPrimary && !hasDirectory) return undefined;
  if (Buffer.byteLength(query) > 512) throw new Error('InvalidInput');

  let primaryGroups: readonly Selection[] | undefined;
  let directoryGroups: readonly Selection[] | undefined;
  const ownerNotes = new Map<string, readonly string[] | Error>();

  if (hasPrimary && primaryKind !== undefined) {
    try {
      primaryGroups = decodeCandidates(
        await providers.question(primaryKind, 'search', {question: 'search', kind: primaryKind, query}),
        primaryKind,
      );
    } catch {
      throw new Error('Unavailable');
    }
    if (providers.provider(primaryKind)?.ownerNotes !== undefined && primaryGroups.length > 0) {
      const resourceIds = [...new Set(primaryGroups.map(item => item.resource.resourceId))];
      let answer: unknown;
      try {
        answer = await providers.question(primaryKind, 'ownerNotes', {
          question: 'ownerNotes',
          kind: primaryKind,
          resourceIds,
        });
      } catch {
        throw new Error('Unavailable');
      }
      if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
      const record = answer as Record<string, unknown>;
      if (record.kind !== primaryKind || !Array.isArray(record.items)) throw new Error('Unavailable');
      for (const item of record.items) {
        if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error('Unavailable');
        const entry = item as Record<string, unknown>;
        if (
          typeof entry.resourceId !== 'string'
          || !Array.isArray(entry.noteIds)
          || !entry.noteIds.every(noteId => typeof noteId === 'string')
        ) {
          throw new Error('Unavailable');
        }
        ownerNotes.set(ownerNotesKey(primaryKind, entry.resourceId), [...entry.noteIds]);
      }
      for (const id of resourceIds) {
        if (!ownerNotes.has(ownerNotesKey(primaryKind, id))) ownerNotes.set(ownerNotesKey(primaryKind, id), []);
      }
    }
  }

  const noteOwnerKind = hasPrimary
    ? RESOURCE_KINDS.find(kind => providers.provider(kind)?.noteOwners !== undefined)
    : undefined;
  const independentNotes = noteOwnerKind !== undefined
    ? await collectIndependentNotes(store, noteOwnerKind, query)
    : undefined;

  if (hasDirectory && directoryKind !== undefined) {
    try {
      directoryGroups = decodeCandidates(
        await providers.question(directoryKind, 'search', {question: 'search', kind: directoryKind, query}),
        directoryKind,
      );
    } catch {
      throw new Error('Unavailable');
    }
  }

  return {
    ...(primaryKind === undefined ? {} : {primaryKind}),
    ...(primaryGroups === undefined ? {} : {primaryGroups}),
    ...(directoryGroups === undefined ? {} : {directoryGroups}),
    ...(ownerNotes.size === 0 ? {} : {ownership: {ownerNotes}}),
    ...(independentNotes === undefined ? {} : {independentNotes}),
  };
}
