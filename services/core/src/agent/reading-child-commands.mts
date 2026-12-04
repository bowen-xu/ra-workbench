// Original agent/reading_child_commands.rs, c54f796: paper-bound children reuse ordinary preparation/runner.
// The wire of two commands of the frozen table (plan 5.18, third step, fifth item). A child
// of a session of a kind a package provides is the package's to spawn: Core has no tool
// that spawns one, no caller of these commands remains, and the scope a child would be
// prepared under is the package's record. The commands keep their names, requests and
// declared errors and answer that no one can run them; they create and change nothing.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../storage/index.mts';
import type {AgentModelResolver} from './model.mts';
import type {SqliteConversationCatalog} from './repository/catalog.mts';
import type {AgentSessionService} from './service.mts';
import * as childCreation from './child-creation.mts';
import type {ArchiveFailure} from './child-archive.mts';
import * as runtime from './child-runtime.mts';
import * as submission from './reading-submission.mts';
export interface Request {parentConversationId: string; parentTurnId: string; paperId: string; paperContextSnapshotId: string; expectedContextHash: string | null; prompt: string; approvedServers: ReadonlySet<string>}
export const RequestSerde = defineSerde<Request>({kind: 'transform', shape: {kind: 'struct', denyUnknown: true, fields: {parentConversationId: {shape: {kind: 'uuid'}}, parentTurnId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, paperContextSnapshotId: {shape: {kind: 'string'}}, expectedContextHash: {shape: {kind: 'option', item: {kind: 'string'}}}, prompt: {shape: {kind: 'string'}}, approvedServers: {shape: {kind: 'array', item: {kind: 'string'}}, default: []}}}, decode(value) {const request = value as Omit<Request, 'approvedServers'> & {approvedServers: readonly string[]}; return {...request, approvedServers: new Set(request.approvedServers)};}, encode(value) {const request = value as Request; return {...request, approvedServers: [...request.approvedServers]};}});
export interface Response {schemaVersion: number; childConversationId: string; requestId: string; turnId: string; contextSnapshotId: string}
export const ResponseSerde = defineSerde<Response>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, childConversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, turnId: {shape: {kind: 'uuid'}}, contextSnapshotId: {shape: {kind: 'uuid'}}}});
export type ChildPreparationReason = {type: 'creationReplayed'} | {type: 'preparation'; reason: submission.Error};
export interface PreparationFailure {childId: string; requestId: string; reason: ChildPreparationReason}
export class Error extends globalThis.Error {
  constructor(readonly kind: 'InvalidRequest' | 'ParentNotRunning' | 'ParentNotFound' | 'StorageUnavailable' | 'CatalogMutation' | 'ChildPreparationUnconfirmed' | 'ArchiveMutation' | 'ChildTrackingUnconfirmed' | 'ExecutionUnavailable' | 'RecoveryUnavailable', readonly detail: childCreation.CreationFailure | PreparationFailure | ArchiveFailure | runtime.TrackingFailure | null = null) {super(kind); this.name = 'ReadingChildError';}
  toJSON(): JsonValue {
    const code = this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
    if (this.kind === 'CatalogMutation') return {code, ...(this.detail as childCreation.CreationFailure).toJSON()};
    if (this.kind === 'ArchiveMutation') return {code, ...(this.detail as ArchiveFailure).toJSON()};
    if (this.kind === 'ChildTrackingUnconfirmed') return {code, ...(this.detail as runtime.TrackingFailure).toJSON()};
    if (this.kind === 'ChildPreparationUnconfirmed') {const detail = this.detail as PreparationFailure; return {code, childId: detail.childId, requestId: detail.requestId, reason: detail.reason.type === 'creationReplayed' ? {type: 'creationReplayed'} : {type: 'preparation', reason: detail.reason.reason.toJSON()}};}
    return {code};
  }
}
export const ErrorSerde = defineSerde<Error>({kind: 'custom', read() {throw new globalThis.Error('reading child error is serialize-only');}, write(value) {return (value as Error).toJSON();}});
/** No one can run these two commands; nothing is created or changed. */
const retired = (): never => {throw new Error('ExecutionUnavailable');};
export async function agentSpawnPaperChild(_store: AppStore, _catalog: SqliteConversationCatalog, _models: AgentModelResolver, _sessions: AgentSessionService, _request: Request): Promise<Response> {return retired();}
export async function agentResumePaperChild(_store: AppStore, _catalog: SqliteConversationCatalog, _models: AgentModelResolver, _sessions: AgentSessionService, _parent: string, _child: string, _paper: string): Promise<Response> {return retired();}
export async function spawnPaperChild(_store: AppStore, _catalog: SqliteConversationCatalog, _models: AgentModelResolver, _sessions: AgentSessionService, _request: Request): Promise<Response> {return retired();}
export async function spawnPaperChildWithId(_store: AppStore, _catalog: SqliteConversationCatalog, _models: AgentModelResolver, _sessions: AgentSessionService, _request: Request, _child: string): Promise<Response> {return retired();}
export async function resumePaperChild(_store: AppStore, _catalog: SqliteConversationCatalog, _models: AgentModelResolver, _sessions: AgentSessionService, _parent: string, _child: string, _paper: string): Promise<Response> {return retired();}
