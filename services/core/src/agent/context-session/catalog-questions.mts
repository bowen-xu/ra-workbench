/** Request-local catalog group search observations (plan 6.5): asks group-level
 * `search`, batch `ownerNotes`, and batch `noteOwners` questions declared on
 * `agent.contextSources` before Core takes its SQL connection for catalog search.
 * Absence of a group `search` declaration preserves Core's existing fallback. */
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../storage/index.mts';
import {Error} from './error.mts';
import {ownerNotesKey, type OwnershipAnswers} from './ownership-questions.mts';
import {SelectionSerde, type ResourceKind, type Selection} from './sources/contracts.mts';
import type {ContextSourceProviders} from './source-providers.mts';

const LIMIT = 60;
const NOTE_PAGE_BATCH = 128;

function isSourceGroupKind(kind: ResourceKind): boolean {
  return kind !== 'noteGroup' && kind.endsWith('Group');
}

function isDirectoryGroupKind(providers: ContextSourceProviders, kind: ResourceKind): boolean {
  const provider = providers.provider(kind);
  if (provider?.search === undefined) return false;
  if (isSourceGroupKind(kind) || kind === 'noteGroup' || kind === 'note' || kind === 'templateCatalog') return false;
  if (provider.directory !== undefined || provider.inventory !== undefined) return true;
  if (kind.endsWith('File') || kind.endsWith('Metadata') || kind.endsWith('Notes') || kind.endsWith('Portrait')) return false;
  if (providers.kinds().includes(`${kind}Group`)) return false;
  return provider.descriptor === undefined && provider.structuredView === undefined && provider.operation === undefined;
}

function isStandaloneContextKind(providers: ContextSourceProviders, kind: ResourceKind): boolean {
  const provider = providers.provider(kind);
  if (provider?.search === undefined) return false;
  if (isSourceGroupKind(kind) || isDirectoryGroupKind(providers, kind)) return false;
  if (kind === 'noteGroup' || kind === 'note' || kind === 'templateCatalog') return false;
  if (kind.endsWith('File') || kind.endsWith('Metadata') || kind.endsWith('Notes') || kind.endsWith('Portrait')) return false;
  if (providers.kinds().includes(`${kind}Group`)) return false;
  return true;
}

export interface CatalogSearchAnswers {
  readonly primaryKind?: ResourceKind;
  readonly primaryGroups?: readonly Selection[];
  readonly directoryGroups?: readonly Selection[];
  readonly standaloneItems?: readonly Selection[];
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
  const kinds = providers.kinds();
  const primaryKinds = kinds.filter(kind => isSourceGroupKind(kind) && providers.provider(kind)?.search !== undefined);
  const directoryKinds = kinds.filter(kind => isDirectoryGroupKind(providers, kind));
  const standaloneKinds = kinds.filter(kind => isStandaloneContextKind(providers, kind));
  const primaryKind = primaryKinds[0];
  const hasPrimary = primaryKinds.length > 0;
  const hasDirectory = directoryKinds.length > 0;
  const hasStandalone = standaloneKinds.length > 0;
  if (!hasPrimary && !hasDirectory && !hasStandalone) return undefined;
  if (Buffer.byteLength(query) > 512) throw new Error('InvalidInput');

  let primaryGroups: Selection[] | undefined;
  let directoryGroups: Selection[] | undefined;
  let standaloneItems: Selection[] | undefined;
  const ownerNotes = new Map<string, readonly string[] | Error>();

  if (hasPrimary) {
    primaryGroups = [];
    for (const kind of primaryKinds) {
      let decoded: Selection[];
      try {
        decoded = decodeCandidates(
          await providers.question(kind, 'search', {question: 'search', kind, query}),
          kind,
        );
      } catch {
        throw new Error('Unavailable');
      }
      primaryGroups.push(...decoded);
      if (providers.provider(kind)?.ownerNotes !== undefined && decoded.length > 0) {
        const resourceIds = [...new Set(decoded.map(item => item.resource.resourceId))];
        let answer: unknown;
        try {
          answer = await providers.question(kind, 'ownerNotes', {
            question: 'ownerNotes',
            kind,
            resourceIds,
          });
        } catch {
          throw new Error('Unavailable');
        }
        if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('Unavailable');
        const record = answer as Record<string, unknown>;
        if (record.kind !== kind || !Array.isArray(record.items)) throw new Error('Unavailable');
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
          ownerNotes.set(ownerNotesKey(kind, entry.resourceId), [...entry.noteIds]);
        }
        for (const id of resourceIds) {
          if (!ownerNotes.has(ownerNotesKey(kind, id))) ownerNotes.set(ownerNotesKey(kind, id), []);
        }
      }
    }
  }

  const noteOwnerKind = hasPrimary
    ? kinds.find(kind => providers.provider(kind)?.noteOwners !== undefined)
    : undefined;
  const independentNotes = noteOwnerKind !== undefined
    ? await collectIndependentNotes(store, noteOwnerKind, query)
    : undefined;

  if (hasDirectory) {
    directoryGroups = [];
    for (const kind of directoryKinds) {
      try {
        directoryGroups.push(...decodeCandidates(
          await providers.question(kind, 'search', {question: 'search', kind, query}),
          kind,
        ));
      } catch {
        throw new Error('Unavailable');
      }
    }
  }

  if (hasStandalone) {
    standaloneItems = [];
    for (const kind of standaloneKinds) {
      try {
        standaloneItems.push(...decodeCandidates(
          await providers.question(kind, 'search', {question: 'search', kind, query}),
          kind,
        ));
      } catch {
        throw new Error('Unavailable');
      }
    }
  }

  return {
    ...(primaryKind === undefined ? {} : {primaryKind}),
    ...(primaryGroups === undefined ? {} : {primaryGroups}),
    ...(directoryGroups === undefined ? {} : {directoryGroups}),
    ...(standaloneItems === undefined ? {} : {standaloneItems}),
    ...(ownerNotes.size === 0 ? {} : {ownership: {ownerNotes}}),
    ...(independentNotes === undefined ? {} : {independentNotes}),
  };
}
