// Original writing_application_commands/native.rs: all host application branches.
import {validatePath} from '@research-assistant/agent-core/workspace';
import type {AppStore} from '../../storage/index.mts';
import type {ApplicationScope, StoredApplication} from '../repository/proposal-applications.mts';
import type {EditorObservation} from '../writing-submission/workspace/apply-editor.mts';
import {WritingSubmissionService} from '../writing-submission.mts';
import {WorkspaceError, confirmChangeSetOf} from '../writing-submission/workspace.mts';
import {WorkspaceError as RepositoryError} from '../repository/execution-workspaces.mts';
import type {ConfirmedWorkspace} from '../repository/execution-workspaces.mts';
import {LeaseError} from '../workspace.mts';
import type {WritingWorkspaceRequest} from '../writing-workspace.mts';
import {Error as CommandError, error as workspaceError, sourceError, type Buffer} from '../writing-workspace-commands.mts';
import {validate as validateProposal, type ProposalRequest} from '../writing-proposal-commands.mts';
import type {Scope, Observation, Request, Response} from '../writing-application-commands.mts';
export function checkedScope(scope: Scope): ApplicationScope {if ([scope.conversationId, scope.manuscriptId, scope.proposalId, scope.operationId].includes('00000000-0000-0000-0000-000000000000')) throw new CommandError('InvalidInput'); return {conversation: scope.conversationId, manuscript: scope.manuscriptId, proposal: scope.proposalId, operation: scope.operationId};}
export function checkedPath(path: string): string {try {validatePath(path);} catch {throw new CommandError('InvalidInput');} return path;}
export function checkedObservation(value: Observation): EditorObservation {checkedPath(value.path); if ([value.sessionId, value.revision].includes('00000000-0000-0000-0000-000000000000') || globalThis.Buffer.byteLength(value.text) > 4 * 1024 * 1024) throw new CommandError('InvalidInput'); return {path: value.path, version: {session_id: value.sessionId, revision: value.revision}, text: value.text};}
export function project(scope: Scope, saved: StoredApplication): Response {return {kind: 'state', schemaVersion: 1, scope, status: saved.status === 'recovery_required' ? 'recoveryRequired' : saved.status === 'rolled_back' ? 'rolledBack' : saved.status, files: saved.files.map(file => ({path: file.path, phase: file.phase, target: file.target.kind === 'Disk' ? {kind: 'disk'} : {kind: 'editor', sessionId: file.target.expected.session_id, revision: file.target.expected.revision, resultRevision: file.target.result_revision}}))};}
export function error(value: unknown): CommandError {
  if (!(value instanceof WorkspaceError)) throw value;
  if (value.kind === 'Lease') {
    if (!(value.original instanceof LeaseError)) throw value;
    if (value.original.code === 'Conflict') return new CommandError('Conflict');
  }
  return workspaceError(value);
}
/** The scope of a resource's work, as a command that names no conversation of its own asks for it before its own connection: the package confirms that the resource still carries work. One it does not confirm is `Denied`, as the command's own lookup of the resource refused; a check that cannot be made is `Unavailable`. */
export async function confirmedScope(store: AppStore, resource: string): Promise<ConfirmedWorkspace> {try {return await confirmChangeSetOf({store}, resource);} catch (cause) {throw new CommandError(cause instanceof RepositoryError && cause.code === 'Denied' ? 'Denied' : 'Unavailable');}}
export async function find(store: AppStore, request: ProposalRequest): Promise<Response | null> {validateProposal(request); let saved; try {saved = await WritingSubmissionService.fromAppStore(store).findProposalApplication(request.conversationId, request.manuscriptId, request.proposalId);} catch (cause) {throw error(cause);} return saved === null ? null : project({conversationId: request.conversationId, manuscriptId: request.manuscriptId, proposalId: request.proposalId, operationId: saved.operation_id}, saved);}
export function buffersRequest(manuscriptId: string, buffers: readonly Buffer[]): WritingWorkspaceRequest {if (buffers.length > 20_000) throw new CommandError('InvalidInput'); return {manuscriptId, buffers: buffers.map(buffer => ({path: buffer.path, expectedDiskSha256: buffer.expectedDiskSha256, text: buffer.text, editor: {session_id: buffer.sessionId, revision: buffer.revision}}))};}
export function checkedBuffers(manuscriptId: string, buffers: readonly Buffer[]): WritingWorkspaceRequest {if (buffers.length > 20_000) throw new CommandError('InvalidInput'); const paths = new Set<string>(); for (const b of buffers) {checkedPath(b.path); if (paths.has(b.path) || [b.sessionId, b.revision].includes('00000000-0000-0000-0000-000000000000') || globalThis.Buffer.byteLength(b.text) > 4 * 1024 * 1024 || globalThis.Buffer.byteLength(b.expectedDiskSha256) !== 64 || ![...globalThis.Buffer.from(b.expectedDiskSha256)].every(c => c >= 48 && c <= 57 || c >= 97 && c <= 102)) throw new CommandError('InvalidInput'); paths.add(b.path);} return buffersRequest(manuscriptId, buffers);}
export async function execute(store: AppStore, request: Request): Promise<Response> {
  const service = WritingSubmissionService.fromAppStore(store), scope = {...request.scope}, checked = checkedScope(scope), sourced = (cause: unknown) => sourceError(cause, checked.conversation, checked.manuscript, checked.operation, error);
  const viaSource = async <T,>(body: () => Promise<T>): Promise<T> => {try {return await body();} catch (cause) {throw sourced(cause);}}, via = async <T,>(body: () => Promise<T>): Promise<T> => {try {return await body();} catch (cause) {throw error(cause);}};
  switch (request.action) {
    case 'prepareRollback': {const workspace = checkedBuffers(scope.manuscriptId, request.buffers); return project(scope, await viaSource(() => service.prepareProposalRollbackWithCheckpoints(checked, workspace, request.checkpointVersions)));}
    case 'rollbackRemainder': {if (request.buffers === null && request.checkpointVersions.length !== 0) throw new CommandError('InvalidInput'); const workspace = request.buffers === null ? null : checkedBuffers(scope.manuscriptId, request.buffers); const saved = workspace === null ? await viaSource(() => service.rollbackProposalRemainder(checked)) : await viaSource(() => service.rollbackProposalRemainderWithCheckpoints(checked, workspace, request.checkpointVersions)); return project(scope, saved);}
    case 'rollbackDisk': return project(scope, await viaSource(() => service.rollbackDiskProposal(checked)));
    case 'reconcileDisk': {const path = checkedPath(request.path); return project(scope, await viaSource(() => service.reconcileDiskProposalFile(checked, path)));}
    case 'applyDisk': {const path = checkedPath(request.path); return project(scope, await viaSource(() => service.applyDiskProposalFile(checked, path)));}
    case 'read': break;
    case 'begin': {const workspace = buffersRequest(scope.manuscriptId, request.buffers); await viaSource(() => service.beginProposalApplication(scope.conversationId, scope.proposalId, scope.operationId, workspace)); break;}
    case 'resume': {const workspace = buffersRequest(scope.manuscriptId, request.buffers); return project(scope, await viaSource(() => service.resumeProposalApplication(checked, workspace)));}
    case 'prepareEditor': {const current = checkedObservation(request.current), admitted = await via(() => service.prepareEditorProposalFile(checked, current)); if (admitted.kind === 'Existing') return project(scope, admitted.value); const edit = admitted.value; return {kind: 'edit', schemaVersion: 1, scope, expected: {path: edit.expected.path, sessionId: edit.expected.version.session_id, revision: edit.expected.version.revision, text: edit.expected.text}, text: edit.text};}
    case 'confirmEditor': {const actual = checkedObservation(request.actual); return project(scope, await via(() => service.confirmEditorProposalFile(checked, actual)));}
    case 'deferEditor': {const path = checkedPath(request.path); return project(scope, await via(() => service.deferEditorProposalFile(checked, path)));}
  }
  return project(scope, await via(() => service.readProposalApplication(checked.conversation, checked.manuscript, checked.proposal, checked.operation)));
}
