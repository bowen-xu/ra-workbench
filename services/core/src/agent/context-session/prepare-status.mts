import {toAgentModelSelection} from '../model/selection.mts';
// Original context_session/prepare_status.rs: immutable typed SQL proof and read-only preparation status.
import type {AppStore} from '../../storage/index.mts';
import type {AgentModelResolver} from '../../ai/agent-configuration.mts';
import type {ContextPrepareIntent, ContextPrepareSource} from '../../data-interface/sql-immediate/context-prepare.mts';
import {SqlImmediateFailure, SqlImmediateDiagnostic, type SqlImmediateReceipt} from '../../data-interface/sql-immediate/types.mts';
import {CatalogMutationProofDto} from '../catalog-commands.mts';
import {PrepareRequestSerde, observePreparationInventory, observePreparationOwnership, type PrepareRequest, type Preview} from './index.mts';
import {observePreparationLabels} from './label-questions.mts';
import {runtime, scope, withSource, type ContextSourceFailure} from './prepare-status/source-error.mts';
export const FAMILY = 'agent.context.submission.prepare';
export class Error extends globalThis.Error {
  constructor(readonly kind: 'Storage' | 'ModelUnavailable' | 'Source', readonly original?: SqlImmediateFailure | ContextSourceFailure) {super(kind === 'ModelUnavailable' ? kind : String(original));}
  toWire(): unknown {if (this.kind === 'Source') return this.original; return this.kind === 'Storage' ? {code: 'storage', reason: this.original} : {code: 'modelUnavailable'};}
  static runtime = runtime; static scope = scope; static withSource = withSource;
}
export type Status = {type: 'committed'; proof: CatalogMutationProofDto; result: Preview} | {type: 'unconfirmed'; detail: SqlImmediateDiagnostic};
export interface Response {schemaVersion: number; intent: PrepareRequest; expectedEpoch: string | null; status: Status}
export function committed(request: PrepareRequest, expectedEpoch: string | null, preview: Preview, receipt: SqlImmediateReceipt): Response {return {schemaVersion: 1, intent: request, expectedEpoch, status: {type: 'committed', result: preview, proof: CatalogMutationProofDto.new({operation_id: receipt.operationId, conversation_id: request.conversationId, epoch: receipt.epoch, sql_fence: receipt.sqlFence.position, replayed: receipt.replayed}, FAMILY)}};}
export function workerFailure(operation: string, writing: boolean): Error {const detail = SqlImmediateDiagnostic.forOperation(operation, undefined, writing ? 'context-prepare-worker' : 'context-prepare-status-worker', writing ? 'context_prepare_outcome_unknown' : 'context_prepare_status_unavailable'); return new Error('Storage', new SqlImmediateFailure(writing ? 'Unknown' : 'Unavailable', detail));}
export const agentReadContextSubmissionPrepareStatus = (store: AppStore, request: PrepareRequest, expectedEpoch: string | null): Promise<Response> => read(store, request, expectedEpoch);
export async function read(store: AppStore, request: PrepareRequest, expectedEpoch: string | null): Promise<Response> {
  const command: ContextPrepareIntent = {request, expectedEpoch}; let status;
  try {status = await store.sharedAgentConnection().contextPrepareStatus(command);} catch (cause) {if (cause instanceof SqlImmediateFailure) throw new Error('Storage', cause); throw workerFailure(request.requestId, false);}
  return status.kind === 'committed' ? committed(request, expectedEpoch, status.preview, status.receipt) : {schemaVersion: 1, intent: request, expectedEpoch, status: {type: 'unconfirmed', detail: status.detail}};
}
export const agentPrepareContextSubmissionProven = (store: AppStore, models: AgentModelResolver, request: PrepareRequest, expectedEpoch: string | null): Promise<Response> => prepare(store, models, request, expectedEpoch);
export async function prepare(store: AppStore, models: AgentModelResolver, request: PrepareRequest, expectedEpoch: string | null): Promise<Response> {
  // Freeze valid requests before replay or any package can suspend the caller.
  let captured = true; try {request = PrepareRequestSerde.decode(PrepareRequestSerde.encode(request));} catch {captured = false;}
  const operation = request.requestId, database = store.sharedAgentConnection(), command: ContextPrepareIntent = {request, expectedEpoch}; let replay;
  try {replay = await database.replayContextPrepare(command);} catch (cause) {if (cause instanceof SqlImmediateFailure) throw new Error('Storage', cause); throw workerFailure(operation, false);}
  if (replay !== null) return committed(request, expectedEpoch, replay[0], replay[1]); let model;
  try {model = await models.prepare('General', request.model === null ? null : toAgentModelSelection(request.model));} catch {throw new Error('ModelUnavailable');} const selection = [model.identity(), model.reasoningEffort(), model.serviceTier()] as const;
  const binding = store.nativeWritingContext();
  const independentlyPrepared = binding !== null && request.resources.some(resource => resource.kind === 'manuscript' || resource.kind === 'manuscriptFile');
  const labels = independentlyPrepared ? undefined : await observePreparationLabels(store, request.resources);
  const inventories = captured && !independentlyPrepared ? await observePreparationInventory(store, request) : undefined;
  const ownership = captured && !independentlyPrepared ? await observePreparationOwnership(store, request) : undefined;
  const source: ContextPrepareSource = {store, model: selection, ...(labels === undefined ? {} : {labels}), ...(inventories === undefined ? {} : {inventories}), ...(ownership === undefined ? {} : {ownership})}; let preview, receipt;
  if (binding !== null && independentlyPrepared) [preview, receipt] = await binding.prepareIndependent(database, command, source);
  else try {[preview, receipt] = await database.prepareContextOwned(command, source);} catch (cause) {if (cause instanceof SqlImmediateFailure) throw new Error('Storage', cause); throw workerFailure(operation, true);}
  return committed(request, expectedEpoch, preview, receipt);
}
