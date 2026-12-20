// Original context_session/configuration.rs: persisted configuration authority; renderer is a cache.
import { isDeepStrictEqual } from 'node:util';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { toI64 } from '@research-assistant/workbench-backend-sdk/integers';
import { decodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isJsonObject, isNilUuid, rustTrim } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/index.mts';
import { SqlImmediateFailure, SqlImmediateDiagnostic, type SqlImmediateReceipt, type SqlImmediateStatus } from '../../data-interface/sql-immediate/types.mts';
import { ContextConfigurationFailure, type ContextConfigurationIntent, type ContextConfigurationSeedIntent, type ContextConfigurationEnvironmentRequest } from '../../data-interface/sql-immediate/context-configuration.mts';
import { CatalogMutationProofDto } from '../catalog-commands.mts';
import { WorkspaceScope, type WorkspaceResourceSource } from '../workspace-resources.mts';
import { Error } from './error.mts';
import { isManagedResource, ResourceSerde, type Resource } from './sources.mts';
import { grantsWithScope, label } from './resource-grants.mts';
import { labelIdentity, observePreparationLabels, type LabelAnswers } from './label-questions.mts';
import { observeInventory, type InventoryAnswers } from './inventory-questions.mts';
import { observeOwnership, type OwnershipAnswers } from './ownership-questions.mts';
import { supportsNoteAccess } from './group-scope.mts';
import { getSubagentBinding } from '../subagents/repository.mts';
import { applyContextRestriction, parseContextRestriction } from '../subagents/context-restriction.mts';

export interface InheritedContextMetadata {
  readonly parentConversationId: string;
  readonly agentType: 'explorer' | 'worker' | 'default';
  readonly maxAccess: 'readOnly' | null;
  readonly focusLabel: string | null;
}

export const InheritedContextMetadataSerde = defineSerde<InheritedContextMetadata>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    parentConversationId: { shape: { kind: 'uuid' } },
    agentType: {
      shape: {
        kind: 'enum',
        variants: [
          { name: 'explorer', unit: true, shape: { kind: 'unit' } },
          { name: 'worker', unit: true, shape: { kind: 'unit' } },
          { name: 'default', unit: true, shape: { kind: 'unit' } },
        ],
      },
    },
    maxAccess: {
      shape: {
        kind: 'option',
        item: {
          kind: 'enum',
          variants: [{ name: 'readOnly', unit: true, shape: { kind: 'unit' } }],
        },
      },
    },
    focusLabel: { shape: { kind: 'option', item: { kind: 'string' } } },
  },
});

export interface Configuration {
  revision: bigint;
  state: JsonValue;
  inherited?: InheritedContextMetadata | null;
}

export interface SaveRequest {
  conversationId: string;
  expectedRevision: bigint;
  state: JsonValue;
}

export interface LegacyContextEntry {
  readonly conversationId: string;
  readonly state: JsonValue;
}

export interface LegacyContextImportResult {
  readonly importedContextCount: bigint;
  readonly deferredContextIds: readonly string[];
}

export interface ConfigurationEnvironment {
  schemaVersion: number;
  operationId: string;
  conversationId: string;
  epoch: string;
  sqlFence: string;
  configuration: Configuration | null;
}
/** Strict `{ revision, state }` codec for the schemaVersion 1
 * `agent_read_context_configuration_environment` wire contract. */
export const StoredConfigurationSerde = defineSerde<Configuration>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    revision: { shape: { kind: 'i64' } },
    state: { shape: { kind: 'json' } },
  },
});
export const ConfigurationSerde = defineSerde<Configuration>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    revision: { shape: { kind: 'i64' } },
    state: { shape: { kind: 'json' } },
    inherited: {
      shape: { kind: 'option', item: { kind: 'ref', resolve: () => InheritedContextMetadataSerde.shape } },
      default: null,
    },
  },
});
export const SaveRequestSerde = defineSerde<SaveRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'i64' } },
    state: { shape: { kind: 'json' } },
  },
});
export const LegacyContextEntrySerde = defineSerde<LegacyContextEntry>({
  kind: 'struct',
  denyUnknown: true,
  fields: { conversationId: { shape: { kind: 'uuid' } }, state: { shape: { kind: 'json' } } },
});
export const LegacyContextImportResultSerde = defineSerde<LegacyContextImportResult>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    importedContextCount: { shape: { kind: 'u64' } },
    deferredContextIds: { shape: { kind: 'array', item: { kind: 'string' } } },
  },
});
export type SaveStatus = {
  type: 'committed';
  proof: CatalogMutationProofDto;
} | {
  type: 'noSqlReceipt';
  epoch: string;
  sqlFence: string;
  closed: boolean;
} | {
  type: 'unconfirmed';
  epoch: string;
  sqlFence: string;
  blocked: boolean;
  closed: boolean;
  reason: string;
};
const json = (value: JsonValue): string => Buffer.from(encodeCanonicalJsonValue(value)).toString();
const workerError = (operation: string, phase: string, writing: boolean): SqlImmediateFailure => new SqlImmediateFailure(writing ? 'Unknown' : 'RecoveryRequired', SqlImmediateDiagnostic.forOperation(operation, undefined, phase, 'configuration_worker_failed'));

function proof(conversation: string, receipt: SqlImmediateReceipt, family: string): CatalogMutationProofDto {
  return CatalogMutationProofDto.new({
    operation_id: receipt.operationId,
    conversation_id: conversation,
    epoch: receipt.epoch,
    sql_fence: receipt.sqlFence.position,
    replayed: receipt.replayed,
  }, family);
}
export const saveProof = (conversation: string, receipt: SqlImmediateReceipt): CatalogMutationProofDto => proof(conversation, receipt, 'agent.context.configuration.save');
export const seedProof = (conversation: string, receipt: SqlImmediateReceipt): CatalogMutationProofDto => proof(conversation, receipt, 'agent.context.configuration.seed');

export function statusDto(conversation: string, status: SqlImmediateStatus, producer: typeof saveProof): SaveStatus {
  return status.kind === 'committed' ? { type: 'committed', proof: producer(conversation, status.receipt) } : status.kind === 'noSqlReceipt' ? {
    type: 'noSqlReceipt',
    epoch: status.epoch,
    sqlFence: status.sqlFence.position.toString(),
    closed: status.closed,
  } : {
    type: 'unconfirmed',
    epoch: status.epoch,
    sqlFence: status.sqlFence.position.toString(),
    blocked: status.blocked,
    closed: status.closed,
    reason: status.reason,
  };
}
export const agentReadContextConfigurationEnvironment = (store: AppStore, request: ContextConfigurationEnvironmentRequest) => readConfigurationEnvironment(store, request);

export async function readConfigurationEnvironment(store: AppStore, request: ContextConfigurationEnvironmentRequest): Promise<ConfigurationEnvironment> {
  let result;
  try {
    result = await store.sharedAgentConnection().contextConfigurationEnvironment(request);
  } catch (cause) {
    if (cause instanceof ContextConfigurationFailure)
      throw cause;
    throw new ContextConfigurationFailure('Storage', workerError(request.operationId, 'context-configuration-environment', false));
  }
  const [fence, configuration] = result;
  return {
    schemaVersion: 1,
    operationId: request.operationId,
    conversationId: request.conversationId,
    epoch: fence.epoch,
    sqlFence: fence.position.toString(),
    configuration: configuration ?? null,
  };
}
export const agentSeedContextConfigurationProven = (store: AppStore, request: ContextConfigurationSeedIntent) => seedConfigurationProven(store, request);

export async function seedConfigurationProven(store: AppStore, request: ContextConfigurationSeedIntent): Promise<CatalogMutationProofDto> {
  let receipt;
  try {
    receipt = await store.sharedAgentConnection().seedContextConfiguration(request);
  } catch (cause) {
    if (cause instanceof ContextConfigurationFailure)
      throw cause;
    throw new ContextConfigurationFailure('Storage', workerError(request.operationId, 'context-configuration-seed', true));
  }
  return seedProof(request.conversationId, receipt);
}
export const agentReadContextConfigurationSeedStatus = (store: AppStore, request: ContextConfigurationSeedIntent) => readConfigurationSeedStatus(store, request);

export async function readConfigurationSeedStatus(store: AppStore, request: ContextConfigurationSeedIntent): Promise<SaveStatus> {
  let status;
  try {
    status = await store.sharedAgentConnection().contextConfigurationSeedStatus(request);
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? cause : workerError(request.operationId, 'context-configuration-seed-status', false);
  }
  return statusDto(request.conversationId, status, seedProof);
}
export const agentSaveContextConfigurationProven = (store: AppStore, request: ContextConfigurationIntent) => saveConfigurationProven(store, request);

export async function saveConfigurationProven(store: AppStore, request: ContextConfigurationIntent): Promise<CatalogMutationProofDto> {
  request = request.clone();
  // Capture the intent before package I/O; SQL retains invalid-intent diagnostics.
  let validIntent = true;
  try {
    request.identity();
  } catch {
    validIntent = false;
  }
  const answers: LabelAnswers = validIntent ? await observeConfigurationLabels(store, request.state) : new Map();
  const inventories = validIntent ? await observeConfigurationInventory(store, request.state) : undefined;
  const ownership = validIntent ? await observeConfigurationOwnership(store, request.state) : undefined;
  let receipt;
  try {
    receipt = await store.sharedAgentConnection().saveContextConfiguration(request, store.workspaceResourceSource(), answers, inventories, ownership);
  } catch (cause) {
    if (cause instanceof ContextConfigurationFailure)
      throw cause;
    throw new ContextConfigurationFailure('Storage', workerError(request.operationId, 'context-configuration-save', true));
  }
  return saveProof(request.conversationId, receipt);
}
export const agentReadContextConfigurationSaveStatus = (store: AppStore, request: ContextConfigurationIntent) => readConfigurationSaveStatus(store, request);

export async function readConfigurationSaveStatus(store: AppStore, request: ContextConfigurationIntent): Promise<SaveStatus> {
  let status;
  try {
    status = await store.sharedAgentConnection().contextConfigurationStatus(request);
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? cause : workerError(request.operationId, 'context-configuration-status', false);
  }
  return statusDto(request.conversationId, status, saveProof);
}

export async function check(db: Connection, conversation: string, write: boolean): Promise<void> {
  let row;
  try {
    row = await db.get('select exists(select 1 from agent_conversations where id=?1 and (?2=0 or archived=0)) as present', [conversation, write ? 1 : 0]);
  } catch {
    throw new Error('Unavailable');
  }
  if (isNilUuid(conversation) || !Boolean(row?.present)) {
    throw new Error('ConversationUnavailable');
  }
  if (write) {
    let binding;
    try {
      binding = await getSubagentBinding(db, conversation);
    } catch {
      throw new Error('Unavailable');
    }
    if (binding !== null) {
      throw new Error('InvalidInput');
    }
  }
}

export function validate(db: Connection, state: JsonValue, source: WorkspaceResourceSource | null, answers?: LabelAnswers, inventories?: InventoryAnswers, ownership?: OwnershipAnswers): Promise<void> {
  return validateWithScope(db, state, source === null ? null : WorkspaceScope.Static(source), answers, inventories, ownership);
}

function jsonArray(value: JsonValue | undefined): readonly JsonValue[] | null {
  return Array.isArray(value) ? value : null;
}

function decodeResources(state: JsonValue): Resource[] {
  if (!isJsonObject(state) || state.schemaVersion !== 1 && state.schemaVersion !== 1n || Object.keys(state).some(key => !['schemaVersion', 'persistent', 'temporary'].includes(key))) {
    throw new Error('InvalidInput');
  }
  const resources: Resource[] = [];
  const identities = new Set<string>();
  for (const key of ['persistent', 'temporary']) {
    const values = jsonArray(state[key]);
    if (values === null)
      throw new Error('InvalidInput');
    for (const selection of values) {
      if (!isJsonObject(selection) || Object.keys(selection).some(key => !['resource', 'label'].includes(key)) || typeof selection.label !== 'string' || rustTrim(selection.label) === '' || Buffer.byteLength(selection.label) > 4096) {
        throw new Error('InvalidInput');
      }
      let resource;
      try {
        resource = ResourceSerde.decode(encodeCanonicalJsonValue(selection.resource ?? null));
      } catch {
        throw new Error('InvalidInput');
      }
      const decodedIdentity = decodeJsonValue(ResourceSerde.encode(resource));
      if (!isJsonObject(decodedIdentity))
        throw new Error('InvalidInput');
      const identity = { ...decodedIdentity };
      if (isManagedResource(resource)) {
        delete identity.access;
      }
      const encoded = json(identity);
      if (identities.has(encoded))
        throw new Error('InvalidInput');
      identities.add(encoded);
      resources.push(resource);
    }
  }
  return resources;
}

export async function validateWithScope(db: Connection, state: JsonValue, source: WorkspaceScope | null, answers?: LabelAnswers, inventories?: InventoryAnswers, ownership?: OwnershipAnswers): Promise<void> {
  await grantsWithScope(db, decodeResources(state), source, answers, inventories, undefined, ownership);
}
// Defer provider failures to their original validation point.
async function observeConfigurationLabels(store: AppStore, state: JsonValue): Promise<LabelAnswers> {
  let resources: Resource[];
  try {
    resources = decodeResources(state);
  } catch {
    return new Map();
  }
  return observePreparationLabels(store, resources);
}

export async function observeConfigurationInventory(store: AppStore, state: JsonValue, includeGroups = false): Promise<InventoryAnswers | undefined> {
  let resources: Resource[];
  try {
    resources = decodeResources(state);
  } catch {
    return undefined;
  }
  if (resources.length > 32 || !includeGroups && !resources.some(resource => resource.kind === 'note')) {
    return undefined;
  }
  return observeInventory(store, resources.filter(supportsNoteAccess));
}

export async function observeConfigurationOwnership(store: AppStore, state: JsonValue): Promise<OwnershipAnswers | undefined> {
  let resources: Resource[];
  try {
    resources = decodeResources(state);
  } catch {
    return undefined;
  }
  if (resources.length > 32)
    return undefined;
  return observeOwnership(store, resources);
}

export function decodeConfigurationResources(state: JsonValue): Resource[] {
  return decodeResources(state);
}

const EMPTY_CONFIGURATION_STATE: JsonValue = {
  schemaVersion: 1n,
  persistent: [],
  temporary: [],
};

const MAX_INHERITANCE_HOPS = 8;

async function readOwnConfigurationRow(db: Connection, conversation: string): Promise<{ revision: bigint; state: JsonValue } | null> {
  const row = await db.get('select revision,state_json from agent_context_configurations where conversation_id=?1', [conversation]);
  if (row === undefined) {
    return null;
  }
  const revision = row.revision;
  if (typeof revision !== 'bigint' && typeof revision !== 'number' || typeof row.state_json !== 'string') {
    throw new Error('Unavailable');
  }
  return { revision: toI64(revision), state: decodeJsonValue(Buffer.from(row.state_json)) };
}

export async function readIn(db: Connection, conversation: string): Promise<Configuration | null> {
  await check(db, conversation, false);
  try {
    const binding = await getSubagentBinding(db, conversation);
    if (binding === null) {
      return await readOwnConfigurationRow(db, conversation);
    }
    // Walk up ancestor bindings (bounded to prevent cycles) and apply restrictions top-down.
    const chain = [binding];
    const visited = new Set<string>([conversation]);
    let cursor = binding.parentConversationId;
    while (chain.length < MAX_INHERITANCE_HOPS && !visited.has(cursor)) {
      visited.add(cursor);
      const parentBinding = await getSubagentBinding(db, cursor);
      if (parentBinding === null) {
        break;
      }
      chain.push(parentBinding);
      cursor = parentBinding.parentConversationId;
    }
    const rootConfig = await readOwnConfigurationRow(db, cursor);
    let state: JsonValue = rootConfig?.state ?? structuredClone(EMPTY_CONFIGURATION_STATE);
    let effectiveMaxAccess: 'readOnly' | null = null;
    for (let index = chain.length - 1; index >= 0; index--) {
      const link = chain[index]!;
      const restriction = parseContextRestriction(link.contextRestrictionJson, link.agentType);
      if (restriction.maxAccess === 'readOnly') {
        effectiveMaxAccess = 'readOnly';
      }
      state = applyContextRestriction(state, restriction);
    }
    return {
      revision: rootConfig?.revision ?? 0n,
      state,
      inherited: {
        parentConversationId: binding.parentConversationId,
        agentType: binding.agentType,
        maxAccess: effectiveMaxAccess,
        focusLabel: binding.focusLabel,
      },
    };
  } catch {
    throw new Error('Unavailable');
  }
}

export async function resourcesIn(db: Connection, conversation: string): Promise<Resource[]> {
  const saved = await readIn(db, conversation);
  if (saved === null)
    throw new Error('Unavailable');
  if (!isJsonObject(saved.state))
    throw new Error('InvalidInput');
  const resources: Resource[] = [];
  for (const key of ['persistent', 'temporary']) {
    const values = jsonArray(saved.state[key]);
    if (values === null)
      throw new Error('InvalidInput');
    for (const selection of values) {
      try {
        resources.push(ResourceSerde.decode(encodeCanonicalJsonValue(isJsonObject(selection) ? selection.resource ?? null : null)));
      } catch {
        throw new Error('InvalidInput');
      }
    }
  }
  return resources;
}

export interface ConfigurationStateObservation {
  readonly labels?: LabelAnswers | undefined;
  readonly inventories?: InventoryAnswers | undefined;
  readonly ownership?: OwnershipAnswers | undefined;
}

export async function observeConfigurationState(store: AppStore, state: JsonValue, includeGroups = false): Promise<ConfigurationStateObservation> {
  return {
    labels: await observeConfigurationLabels(store, state),
    inventories: await observeConfigurationInventory(store, state, includeGroups),
    ownership: await observeConfigurationOwnership(store, state),
  };
}
const INSERT = "insert into agent_context_configurations(conversation_id,revision,state_json,updated_at) values(?1,1,?2,strftime('%Y-%m-%dT%H:%M:%fZ','now')) on conflict(conversation_id) do nothing";

export async function importLegacyIn(db: Connection, conversation: string, state: JsonValue, writing: WorkspaceResourceSource | null, inventories?: InventoryAnswers, observation?: ConfigurationStateObservation): Promise<void> {
  if (isNilUuid(conversation))
    throw new Error('InvalidInput');
  let row;
  try {
    row = await db.get('select exists(select 1 from agent_conversations where id=?1) as present', [conversation]);
  } catch {
    throw new Error('Unavailable');
  }
  if (!Boolean(row?.present) || await readIn(db, conversation) !== null)
    return;
  if (Buffer.byteLength(json(state)) > 1048576)
    throw new Error('InvalidInput');
  await validate(db, state, writing, observation?.labels, observation?.inventories ?? inventories, observation?.ownership);
  try {
    await db.run(INSERT, [conversation, json(state)]);
  } catch {
    throw new Error('Unavailable');
  }
}

export async function seedIn(db: Connection, conversation: string, resources: readonly Resource[], writing: WorkspaceResourceSource | null): Promise<void> {
  await check(db, conversation, true);
  const selections = [];
  for (const resource of resources) {
    selections.push({
      resource: decodeJsonValue(ResourceSerde.encode(resource)),
      label: await label(db, resource, writing),
    });
  }
  const state = {
    schemaVersion: 1n,
    persistent: selections,
    temporary: [],
  };
  await validate(db, state, writing);
  try {
    await db.run(INSERT, [conversation, json(state)]);
  } catch {
    throw new Error('Unavailable');
  }
}
export type ConfigurationObservation = ({
  configuration: Configuration | null;
} & ConfigurationStateObservation) | {
  failure: unknown;
};

export async function observeStoredConfiguration(store: AppStore, conversation: string, includeGroups = false): Promise<ConfigurationObservation | undefined> {
  if (store.contextSourceProviders() === null)
    return undefined;
  try {
    const guard = await store.connection();
    let configuration: Configuration | null;
    try {
      configuration = await readIn(guard.raw, conversation);
    } finally {
      await guard.close();
    }
    return configuration === null
      ? { configuration, inventories: undefined }
      : {
        configuration,
        ...await observeConfigurationState(store, configuration.state, includeGroups),
      };
  } catch (failure) {
    return { failure };
  }
}

export function configurationState(saved: Configuration | null, observed?: ConfigurationObservation): ConfigurationStateObservation | undefined {
  if (observed === undefined)
    return undefined;
  if ('failure' in observed)
    throw observed.failure;
  if (!isDeepStrictEqual(saved, observed.configuration)) {
    throw new Error('ConfirmationMismatch');
  }
  return {
    labels: observed.labels,
    inventories: observed.inventories,
    ownership: observed.ownership,
  };
}

export function configurationInventories(saved: Configuration | null, observed?: ConfigurationObservation): InventoryAnswers | undefined {
  return configurationState(saved, observed)?.inventories;
}

export async function addCreatedIn(db: Connection, conversation: string, resource: Resource, writing: WorkspaceResourceSource | null, observed?: ConfigurationObservation, createdLabel?: string): Promise<void> {
  await check(db, conversation, true);
  const saved = await readIn(db, conversation);
  if (saved === null) {
    configurationState(saved, observed);
    return seedIn(db, conversation, [resource], writing);
  }
  const id = decodeJsonValue(ResourceSerde.encode(resource));
  if (!isJsonObject(id))
    throw new Error('InvalidInput');
  const state = isJsonObject(saved.state) ? saved.state : null;
  if (state !== null && ['persistent', 'temporary'].some(key => jsonArray(state[key])?.some(selection => {
    const selected = isJsonObject(selection) ? selection.resource : null;
    return selected !== undefined && isJsonObject(selected) && selected.kind === id.kind && selected.resourceId === id.resourceId;
  }))) {
    return;
  }
  const persistent = state === null ? null : jsonArray(state.persistent);
  if (state === null || persistent === null)
    throw new Error('Unavailable');
  const observedState = configurationState(saved, observed);
  const mergedLabels = createdLabel !== undefined
    ? new Map([...(observedState?.labels ?? []), [labelIdentity(resource), createdLabel]])
    : observedState?.labels;
  const resolvedLabel = createdLabel ?? await label(db, resource, writing, mergedLabels);
  const ownedState = {
    ...state,
    persistent: [...persistent, { resource: id, label: resolvedLabel }],
  };
  await validate(db, ownedState, writing, mergedLabels, observedState?.inventories, observedState?.ownership);
  let changed;
  try {
    changed = await db.run("update agent_context_configurations set state_json=?2,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where conversation_id=?1 and revision=?3", [conversation, json(ownedState), saved.revision]);
  } catch {
    throw new Error('Unavailable');
  }
  if (changed.changes !== 1)
    throw new Error('ConfirmationMismatch');
}
export const agentReadContextConfiguration = (store: AppStore, conversation: string, initializeInternal: boolean | null) => readConfiguration(store, conversation, initializeInternal);
const fallbackResourceSource = (store: AppStore) => store.workspaceResourceSource();

export async function readConfiguration(store: AppStore, conversation: string, _initializeInternal: boolean | null): Promise<Configuration | null> {
  const guard = await store.connection();
  try {
    return await readIn(guard.raw, conversation);
  } finally {
    await guard.close();
  }
}
export const agentSaveContextConfiguration = (store: AppStore, request: SaveRequest) => saveConfiguration(store, request);

export async function saveConfiguration(store: AppStore, request: SaveRequest): Promise<Configuration> {
  if (request.expectedRevision < 0n || Buffer.byteLength(json(request.state)) > 1048576) {
    throw new Error('InvalidInput');
  }
  request = { ...request, state: structuredClone(request.state) };
  const answers = await observeConfigurationLabels(store, request.state);
  const inventories = await observeConfigurationInventory(store, request.state);
  const ownership = await observeConfigurationOwnership(store, request.state);
  const guard = await store.connection();
  try {
    const db = guard.raw;
    await db.exec('BEGIN IMMEDIATE');
    try {
      await check(db, request.conversationId, true);
      await validate(db, request.state, fallbackResourceSource(store), answers, inventories, ownership);
      const current = await readIn(db, request.conversationId);
      if ((current?.revision ?? 0n) !== request.expectedRevision) {
        throw new Error('ConfirmationMismatch');
      }
      if (request.expectedRevision === 0x7fffffffffffffffn) {
        throw new Error('InvalidInput');
      }
      const revision = request.expectedRevision + 1n;
      try {
        await db.run("insert into agent_context_configurations(conversation_id,revision,state_json,updated_at) values(?1,?2,?3,strftime('%Y-%m-%dT%H:%M:%fZ','now')) on conflict(conversation_id) do update set revision=excluded.revision,state_json=excluded.state_json,updated_at=excluded.updated_at", [request.conversationId, revision, json(request.state)]);
        await db.exec('COMMIT');
      } catch {
        throw new Error('Unavailable');
      }
      return { revision, state: request.state };
    } finally {
      if (db.inTransaction)
        await db.exec('ROLLBACK');
    }
  } finally {
    await guard.close();
  }
}

export async function agentImportLegacyContextConfigurations(
  store: AppStore,
  contexts: readonly LegacyContextEntry[],
): Promise<LegacyContextImportResult> {
  const entries = structuredClone(contexts);
  const existingMask: boolean[] = [];
  {
    const probe = await store.connection();
    try {
      for (const entry of entries) {
        if (isNilUuid(entry.conversationId)) {
          existingMask.push(false);
          continue;
        }
        const row = await probe.raw.get(
          'select exists(select 1 from agent_conversations where id=?1) as present',
          [entry.conversationId],
        );
        existingMask.push(Boolean(row?.present));
      }
    } finally {
      await probe.close();
    }
  }
  const observations: (ConfigurationStateObservation | undefined)[] = [];
  for (const [index, entry] of entries.entries()) {
    observations.push(existingMask[index] ? await observeConfigurationState(store, entry.state) : undefined);
  }
  const guard = await store.connection();
  try {
    const db = guard.raw;
    let importedContextCount = 0n;
    const deferredContextIds: string[] = [];
    for (const [index, entry] of entries.entries()) {
      if (!existingMask[index]) continue;
      let before: Configuration | null;
      try {
        before = await readIn(db, entry.conversationId);
      } catch (cause) {
        if (cause instanceof Error && cause.kind === 'ConversationUnavailable') continue;
        throw cause;
      }
      const observed = observations[index];
      if (before !== null)
        continue;
      try {
        await importLegacyIn(db, entry.conversationId, entry.state, fallbackResourceSource(store) ?? null, observed?.inventories, observed);
      } catch (cause) {
        if (cause instanceof Error && cause.kind === 'Unavailable') {
          deferredContextIds.push(entry.conversationId);
          continue;
        }
        throw cause;
      }
      if (await readIn(db, entry.conversationId) !== null)
        importedContextCount++;
    }
    return { importedContextCount, deferredContextIds };
  } finally {
    await guard.close();
  }
}
