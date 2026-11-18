// Original writing_application_commands.rs: host-only application coordination.
import {defineSerde, type Shape} from '@research-assistant/workbench-backend-sdk/serde';
import type {AppStore} from '../storage/index.mts';
import {BufferSerde, Error as WorkspaceCommandError, sourceError, type Buffer} from './writing-workspace-commands.mts';
import {UndoCheckpointVersionSerde, type UndoCheckpointVersion} from './writing-submission/workspace/undo-checkpoint.mts';
import type {WorkspaceError} from './writing-submission/workspace.mts';
import type {ApplicationScope} from './repository/proposal-applications.mts';
import type {ProposalRequest} from './writing-proposal-commands.mts';
import * as native from './writing-application-commands/native.mts';
export * as discovery from './writing-application-commands/discovery.mts';
export * as restoration from './writing-application-commands/restoration.mts';
export * as undo from './writing-application-commands/undo.mts';
export * as undoRestoration from './writing-application-commands/undo-restoration.mts';
export interface Scope {conversationId: string; manuscriptId: string; proposalId: string; operationId: string}
export const ScopeSerde = defineSerde<Scope>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, manuscriptId: {shape: {kind: 'uuid'}}, proposalId: {shape: {kind: 'uuid'}}, operationId: {shape: {kind: 'uuid'}}}});
export interface Observation {path: string; sessionId: string; revision: string; text: string}
export const ObservationSerde = defineSerde<Observation>({kind: 'struct', denyUnknown: true, fields: {path: {shape: {kind: 'string'}}, sessionId: {shape: {kind: 'uuid'}}, revision: {shape: {kind: 'uuid'}}, text: {shape: {kind: 'string'}}}});
export function checkpointSourceError(cause: WorkspaceError, scope: ApplicationScope | null): WorkspaceCommandError {return scope === null ? native.error(cause) : sourceError(cause, scope.conversation, scope.manuscript, scope.operation, native.error);}
export type Request = {action: 'begin' | 'resume'; scope: Scope; buffers: readonly Buffer[]} | {action: 'read' | 'rollbackDisk'; scope: Scope} | {action: 'prepareEditor'; scope: Scope; current: Observation} | {action: 'confirmEditor'; scope: Scope; actual: Observation} | {action: 'deferEditor' | 'applyDisk' | 'reconcileDisk'; scope: Scope; path: string} | {action: 'prepareRollback'; scope: Scope; buffers: readonly Buffer[]; checkpointVersions: readonly UndoCheckpointVersion[]} | {action: 'rollbackRemainder'; scope: Scope; buffers: readonly Buffer[] | null; checkpointVersions: readonly UndoCheckpointVersion[]};
const scopeField = {scope: {shape: ScopeSerde.shape}}, buffers: Shape = {kind: 'array', item: BufferSerde.shape}, versions = {shape: {kind: 'array', item: UndoCheckpointVersionSerde.shape} as Shape, default: []}, struct = (fields: object): Shape => ({kind: 'struct', denyUnknown: true, fields});
export const RequestSerde = defineSerde<Request>({kind: 'enum', tag: 'action', denyUnknown: true, variants: [...['begin', 'resume'].map(name => ({name, shape: struct({...scopeField, buffers: {shape: buffers}})})), ...['read', 'rollbackDisk'].map(name => ({name, shape: struct(scopeField)})), {name: 'prepareEditor', shape: struct({...scopeField, current: {shape: ObservationSerde.shape}})}, {name: 'confirmEditor', shape: struct({...scopeField, actual: {shape: ObservationSerde.shape}})}, ...['deferEditor', 'applyDisk', 'reconcileDisk'].map(name => ({name, shape: struct({...scopeField, path: {shape: {kind: 'string'}}})})), {name: 'prepareRollback', shape: struct({...scopeField, buffers: {shape: buffers}, checkpointVersions: versions})}, {name: 'rollbackRemainder', shape: struct({...scopeField, buffers: {shape: {kind: 'option', item: buffers}, default: null}, checkpointVersions: versions})}]});
export type Target = {kind: 'disk'} | {kind: 'editor'; sessionId: string; revision: string; resultRevision: string | null};
export interface File {path: string; phase: string; target: Target}
export const TargetSerde = defineSerde<Target>({kind: 'enum', tag: 'kind', variants: [{name: 'disk', shape: {kind: 'struct', denyUnknown: false, fields: {}}}, {name: 'editor', shape: {kind: 'struct', denyUnknown: false, fields: {sessionId: {shape: {kind: 'uuid'}}, revision: {shape: {kind: 'uuid'}}, resultRevision: {shape: {kind: 'option', item: {kind: 'uuid'}}}}}}]});
export const FileSerde = defineSerde<File>({kind: 'struct', denyUnknown: false, fields: {path: {shape: {kind: 'string'}}, phase: {shape: {kind: 'string'}}, target: {shape: TargetSerde.shape}}});
export type Response = {kind: 'state'; schemaVersion: number; scope: Scope; status: string; files: readonly File[]} | {kind: 'edit'; schemaVersion: number; scope: Scope; expected: Observation; text: string};
export const ResponseSerde = defineSerde<Response>({kind: 'enum', tag: 'kind', variants: [{name: 'state', shape: {kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, scope: {shape: ScopeSerde.shape}, status: {shape: {kind: 'string'}}, files: {shape: {kind: 'array', item: FileSerde.shape}}}}}, {name: 'edit', shape: {kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, scope: {shape: ScopeSerde.shape}, expected: {shape: ObservationSerde.shape}, text: {shape: {kind: 'string'}}}}}]});
export {execute, find} from './writing-application-commands/native.mts';
export async function agentFindWritingProposalApplication(store: AppStore, request: ProposalRequest): Promise<Response | null> {if (process.platform !== 'darwin') throw new WorkspaceCommandError('UnsupportedPlatform'); return native.find(store, request);}
export async function agentWritingProposalApplication(store: AppStore, request: Request): Promise<Response> {if (process.platform !== 'darwin') throw new WorkspaceCommandError('UnsupportedPlatform'); return native.execute(store, request);}
