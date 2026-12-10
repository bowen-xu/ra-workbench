/** Context sources a package reads on demand for Agent sessions (plan 4.5, second
 * extension point). A session's context names its sources by kind. When a tool
 * needs the current content of a source whose kind a package provides, Core asks
 * the package's declared read operation instead of reading the source itself. */
import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';
import {RESOURCE_KINDS, type ResourceKind} from '../agent/context-session/sources/contracts.mts';

export interface PluginContextSource {
  readonly kind: ResourceKind;
  /** The content read of the source, outside Core's connection. Absent when the
   * entry carries only questions (plan 6.5: the resource engine's named reads). */
  readonly operation?: string;
  readonly capability?: string;
  /** The directory question of the kind (plan 6.5, first slice): the active
   * manuscripts' identities and titles, or one manuscript's title. A declared
   * read operation. */
  readonly directory?: string;
  readonly directoryCapability?: string;
  /** The search question of the kind (plan 6.5, second slice): the candidates of
   * the kind that match a query, each with its label. A declared read operation. */
  readonly search?: string;
  readonly searchCapability?: string;
  /** The current label of one fully identified resource. A declared read operation. */
  readonly label?: string;
  readonly labelCapability?: string;
  readonly inventory?: string;
  readonly inventoryCapability?: string;
  readonly memberOwner?: string;
  readonly memberOwnerCapability?: string;
  readonly noteOwners?: string;
  readonly noteOwnersCapability?: string;
  readonly descriptor?: string;
  readonly descriptorCapability?: string;
  readonly ownerNotes?: string;
  readonly ownerNotesCapability?: string;
  readonly structuredView?: string;
  readonly structuredViewCapability?: string;
}

const object = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Readonly<Record<string, unknown>>, fields: readonly string[]) => Object.keys(value).every(key => fields.includes(key));

/** The `contextSources` of the manifest's `agent` section. A source is read, and
 * its questions are asked, by declared read operations of the package's backend;
 * `fail` reports the first invalid field. A kind appears once, and a package
 * without a backend has nothing to read with. */
export function decodeContextSources(value: unknown, operations: readonly PluginDataOperation[], hasBackend: boolean, fail: (field: string) => never): readonly PluginContextSource[] {
  if (value === undefined) return [];
  // There are as many entries at most as there are kinds, one for each.
  if (!Array.isArray(value) || value.length === 0 || value.length > RESOURCE_KINDS.length || !hasBackend) return fail('agent.contextSources');
  const kinds = new Set<string>();
  return value.map((item, index) => {
    const field = `agent.contextSources[${index}]`;
    if (!object(item) || !exact(item, ['kind', 'operation', 'directory', 'search', 'label', 'inventory', 'memberOwner', 'noteOwners', 'descriptor', 'ownerNotes', 'structuredView'])) return fail(field);
    if (typeof item.kind !== 'string' || !RESOURCE_KINDS.includes(item.kind as ResourceKind) || kinds.has(item.kind)) return fail(`${field}.kind`);
    // The content read or a question must be present: a bare kind answers nothing.
    if (item.operation === undefined && item.directory === undefined && item.search === undefined && item.label === undefined && item.inventory === undefined && item.memberOwner === undefined && item.noteOwners === undefined && item.descriptor === undefined && item.ownerNotes === undefined && item.structuredView === undefined) return fail(`${field}.operation`);
    kinds.add(item.kind);
    // An operation the package does not declare, or a write one, cannot read.
    const named = (value: unknown): {name: string; capability: string} | undefined => {
      if (value === undefined) return undefined;
      const operation = typeof value === 'string' ? operations.find(candidate => candidate.name === value) : undefined;
      if (operation === undefined || operation.access !== 'read') return undefined;
      return {name: operation.name, capability: operation.capability};
    };
    const content = named(item.operation), directory = named(item.directory), search = named(item.search), label = named(item.label), inventory = named(item.inventory), memberOwner = named(item.memberOwner), noteOwners = named(item.noteOwners), descriptor = named(item.descriptor), ownerNotes = named(item.ownerNotes), structuredView = named(item.structuredView);
    if (item.operation !== undefined && content === undefined) return fail(`${field}.operation`);
    if (item.directory !== undefined && directory === undefined) return fail(`${field}.directory`);
    if (item.search !== undefined && search === undefined) return fail(`${field}.search`);
    if (item.label !== undefined && label === undefined) return fail(`${field}.label`);
    if (item.inventory !== undefined && inventory === undefined) return fail(`${field}.inventory`);
    if (item.memberOwner !== undefined && memberOwner === undefined) return fail(`${field}.memberOwner`);
    if (item.noteOwners !== undefined && noteOwners === undefined) return fail(`${field}.noteOwners`);
    if (item.descriptor !== undefined && descriptor === undefined) return fail(`${field}.descriptor`);
    if (item.ownerNotes !== undefined && ownerNotes === undefined) return fail(`${field}.ownerNotes`);
    if (item.structuredView !== undefined && structuredView === undefined) return fail(`${field}.structuredView`);
    return {kind: item.kind as ResourceKind, ...(content === undefined ? {} : {operation: content.name, capability: content.capability}),
      ...(directory === undefined ? {} : {directory: directory.name, directoryCapability: directory.capability}),
      ...(search === undefined ? {} : {search: search.name, searchCapability: search.capability}),
      ...(label === undefined ? {} : {label: label.name, labelCapability: label.capability}),
      ...(inventory === undefined ? {} : {inventory: inventory.name, inventoryCapability: inventory.capability}),
      ...(memberOwner === undefined ? {} : {memberOwner: memberOwner.name, memberOwnerCapability: memberOwner.capability}),
      ...(noteOwners === undefined ? {} : {noteOwners: noteOwners.name, noteOwnersCapability: noteOwners.capability}),
      ...(descriptor === undefined ? {} : {descriptor: descriptor.name, descriptorCapability: descriptor.capability}),
      ...(ownerNotes === undefined ? {} : {ownerNotes: ownerNotes.name, ownerNotesCapability: ownerNotes.capability}),
      ...(structuredView === undefined ? {} : {structuredView: structuredView.name, structuredViewCapability: structuredView.capability})};
  });
}
