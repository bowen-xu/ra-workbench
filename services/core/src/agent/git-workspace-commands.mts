// Original agent/git_workspace_commands.rs. Paths derive from the manuscript and durable registry, never caller-selected directories.
import {randomUUID} from 'node:crypto';
import {mkdir, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {GitError, GitWorktreeSerde, type GitRepository, type GitWorktree} from '@research-assistant/agent-core/git';
import {isNilUuid} from '@research-assistant/agent-core/primitives';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {AppStore} from '../storage/app-store.mts';
import {OwnedTransaction} from '../hbs-storage/boundary.mts';
import {GitServiceError, GitWorkspaceService} from './git.mts';
import * as registry from './repository/git-workspaces.mts';
export interface CreateRequest {manuscriptId: string; revision: string | null;}
export interface ListRequest {manuscriptId: string;}
export interface RemoveRequest {manuscriptId: string; worktreeId: string; discardChanges: boolean;}
export interface WorktreeView {schemaVersion: number; id: string; manuscriptId: string; repositoryRoot: string; worktreePath: string; revision: string; state: string; git: GitWorktree | null; status: WorktreeStatus | null;}
export interface WorktreeStatus {dirty: boolean; stagedCount: bigint; unstagedCount: bigint; untrackedCount: bigint;}
export const CreateRequestSerde = defineSerde<CreateRequest>({kind: 'struct', denyUnknown: true, fields: {manuscriptId: {shape: {kind: 'uuid'}}, revision: {shape: {kind: 'option', item: {kind: 'string'}}}}});
export const ListRequestSerde = defineSerde<ListRequest>({kind: 'struct', denyUnknown: true, fields: {manuscriptId: {shape: {kind: 'uuid'}}}});
export const RemoveRequestSerde = defineSerde<RemoveRequest>({kind: 'struct', denyUnknown: true, fields: {manuscriptId: {shape: {kind: 'uuid'}}, worktreeId: {shape: {kind: 'uuid'}}, discardChanges: {shape: {kind: 'bool'}}}});
export const WorktreeStatusSerde = defineSerde<WorktreeStatus>({kind: 'struct', denyUnknown: false, fields: {dirty: {shape: {kind: 'bool'}}, stagedCount: {shape: {kind: 'usize'}}, unstagedCount: {shape: {kind: 'usize'}}, untrackedCount: {shape: {kind: 'usize'}}}});
export const WorktreeViewSerde = defineSerde<WorktreeView>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, id: {shape: {kind: 'uuid'}}, manuscriptId: {shape: {kind: 'uuid'}}, repositoryRoot: {shape: {kind: 'string'}}, worktreePath: {shape: {kind: 'string'}}, revision: {shape: {kind: 'string'}}, state: {shape: {kind: 'string'}}, git: {shape: {kind: 'option', item: {kind: 'ref', resolve: () => GitWorktreeSerde.shape}}}, status: {shape: {kind: 'option', item: {kind: 'ref', resolve: () => WorktreeStatusSerde.shape}}}}});
export class WorktreeError extends Error {
  constructor(readonly kind: 'InvalidInput' | 'ManuscriptNotFound' | 'NotAGitRepository' | 'WorktreeNotFound' | 'DirtyWorktree' | 'RecoveryRequired' | 'Conflict' | 'GitUnavailable') {super(kind); this.name = 'WorktreeError';}
  toJSON(): string {return {InvalidInput: 'invalid_input', ManuscriptNotFound: 'manuscript_not_found', NotAGitRepository: 'not_a_git_repository', WorktreeNotFound: 'worktree_not_found', DirtyWorktree: 'dirty_worktree', RecoveryRequired: 'recovery_required', Conflict: 'conflict', GitUnavailable: 'git_unavailable'}[this.kind];}
}
function mapGit(cause: unknown): WorktreeError {if (cause instanceof GitServiceError) {if (cause.kind === 'Path') return new WorktreeError('Conflict'); if (cause.kind === 'Command' || cause.kind === 'Core' && cause.original instanceof GitError && cause.original.code === 'NotRepository') return new WorktreeError('NotAGitRepository');} return new WorktreeError('GitUnavailable');}
function view(record: registry.Record, git: GitWorktree | null, status: WorktreeStatus | null): WorktreeView {return {schemaVersion: 1, id: record.id, manuscriptId: record.manuscript_id, repositoryRoot: record.repository_root, worktreePath: record.worktree_path, revision: record.revision, state: record.state, git, status};}
async function activeManuscript(store: AppStore, id: string): Promise<void> {
  if (isNilUuid(id)) throw new WorktreeError('InvalidInput'); let active;
  let db; try {db = await store.connection(); try {const row = await db.raw.get("select exists(select 1 from manuscripts where id=?1 and status='active')", [id]); if (row === undefined) throw new WorktreeError('GitUnavailable'); const value = Object.values(row)[0]; if (typeof value !== 'number' && typeof value !== 'bigint') throw new WorktreeError('GitUnavailable'); active = value !== 0 && value !== 0n;} finally {await db.close();}} catch {throw new WorktreeError('GitUnavailable');}
  if (!active) throw new WorktreeError('ManuscriptNotFound');
}
async function create(store: AppStore, request: CreateRequest): Promise<WorktreeView> {
  await activeManuscript(store, request.manuscriptId); const sourceDirectory = store.writingSourceDirectory(); if (sourceDirectory == null) throw new WorktreeError('ManuscriptNotFound');
  let source; try {source = await sourceDirectory(store.manuscriptDirectory(), request.manuscriptId);} catch {throw new WorktreeError('ManuscriptNotFound');}
  const service = GitWorkspaceService.default(); let repository; try {repository = await service.inspect(source);} catch (cause) {throw mapGit(cause);}
  const id = randomUUID(), revision = request.revision ?? 'HEAD', root = join(store.agentWorkspaceDirectory(), 'git', request.manuscriptId); try {await mkdir(root, {recursive: true});} catch {throw new WorktreeError('GitUnavailable');}
  let path; try {path = await service.createWorktree(repository, join(root, id), revision);} catch (cause) {throw mapGit(cause);}
  const record: registry.Record = {id, manuscript_id: request.manuscriptId, repository_root: repository.root, worktree_path: path, revision, state: 'active'};
  // Preserve the original early connection/begin failure behavior; cleanup below belongs only to completed insert/commit outcomes.
  let db; try {db = await store.connection();} catch {throw new WorktreeError('GitUnavailable');} let insertError: WorktreeError | null = null;
  try {
    let tx; try {tx = await OwnedTransaction.begin(db.raw);} catch {throw new WorktreeError('GitUnavailable');}
    try {try {await registry.insertIn(db.raw, record);} catch (cause) {insertError = new WorktreeError(cause instanceof registry.GitWorkspaceError && cause.code === 'Conflict' ? 'Conflict' : 'GitUnavailable');}
      if (insertError === null) {try {await tx.commit();} catch {insertError = new WorktreeError('GitUnavailable');}}
    } finally {await tx[Symbol.asyncDispose]();}
  } finally {await db.close();}
  if (insertError !== null) {try {await service.removeWorktree(repository, path, true);} catch { /* Original cleanup result is deliberately ignored for an unexposed newly created worktree. */ } throw new WorktreeError('Conflict');}
  let git; try {git = await service.openWorktree(repository, path);} catch {git = null;} return view(record, git, await worktreeStatus(service, repository, git));
}
async function list(store: AppStore, request: ListRequest): Promise<WorktreeView[]> {
  await activeManuscript(store, request.manuscriptId); let records;
  try {const db = await store.connection(); try {records = await registry.list(db.raw, request.manuscriptId);} finally {await db.close();}} catch {throw new WorktreeError('GitUnavailable');}
  const service = GitWorkspaceService.default(), output: WorktreeView[] = [];
  for (const saved of records) {
    const record = {...saved}, repository: GitRepository = {root: record.repository_root, git_dir: '', worktree: record.repository_root, head: null, branch: null, remotes: new Map()};
    let git; try {git = await service.openWorktree(repository, record.worktree_path);} catch {git = null;} const status = await worktreeStatus(service, repository, git);
    if (git === null && record.state === 'active') {
      record.state = 'recovery_required'; let db;
      try {db = await store.connection(); let tx; try {tx = await OwnedTransaction.begin(db.raw);} catch {tx = null;}
        if (tx !== null) {try {try {await registry.markRecoveryRequiredIn(db.raw, record.id);} catch { /* Original best-effort reconciliation still attempts commit after mark failure. */ } try {await tx.commit();} catch { /* Original listing remains available even when the recovery marker cannot settle. */ }} finally {await tx[Symbol.asyncDispose]();}}
      } catch { /* Original list only best-effort records the observed missing worktree. */ } finally {if (db !== undefined) await db.close();}
    }
    output.push(view(record, git, status));
  }
  return output;
}
async function worktreeStatus(service: GitWorkspaceService, repository: GitRepository, worktree: GitWorktree | null): Promise<WorktreeStatus | null> {
  if (worktree === null) return null; const statusRepository: GitRepository = {root: worktree.path, git_dir: repository.git_dir, worktree: worktree.path, head: worktree.head, branch: worktree.branch, remotes: new Map(repository.remotes)};
  let entries; try {[, entries] = await service.status(statusRepository);} catch {return null;}
  return {dirty: entries.length !== 0, stagedCount: BigInt(entries.filter(entry => entry.staged).length), unstagedCount: BigInt(entries.filter(entry => entry.unstaged).length), untrackedCount: BigInt(entries.filter(entry => entry.kind === 'untracked').length)};
}
async function remove(store: AppStore, request: RemoveRequest): Promise<void> {
  await activeManuscript(store, request.manuscriptId); let record;
  try {const db = await store.connection(); try {record = await registry.read(db.raw, request.manuscriptId, request.worktreeId);} finally {await db.close();}} catch {throw new WorktreeError('GitUnavailable');}
  if (record === null) throw new WorktreeError('WorktreeNotFound'); if (record.state === 'released') return; if (record.state === 'recovery_required' && !request.discardChanges) throw new WorktreeError('RecoveryRequired');
  if (record.state === 'recovery_required' && request.discardChanges && !await pathExists(record.worktree_path)) {await release(store, record.id); return;}
  const service = GitWorkspaceService.default(); let repository; try {repository = await service.inspect(record.repository_root);} catch (cause) {throw mapGit(cause);}
  let worktree; try {worktree = await service.openWorktree(repository, record.worktree_path);} catch {throw new WorktreeError('RecoveryRequired');}
  let entries; try {[, entries] = await service.status({root: worktree.path, git_dir: repository.git_dir, worktree: worktree.path, head: worktree.head, branch: worktree.branch, remotes: new Map()});} catch (cause) {throw mapGit(cause);}
  if (entries.length !== 0 && !request.discardChanges) throw new WorktreeError('DirtyWorktree');
  try {await service.removeWorktree(repository, record.worktree_path, request.discardChanges);} catch (cause) {throw mapGit(cause);}
  await release(store, record.id);
}
async function release(store: AppStore, id: string): Promise<void> {
  let db; try {db = await store.connection();} catch {throw new WorktreeError('GitUnavailable');}
  try {let tx; try {tx = await OwnedTransaction.begin(db.raw);} catch {throw new WorktreeError('GitUnavailable');} try {try {await registry.releaseIn(db.raw, id);} catch {throw new WorktreeError('Conflict');} try {await tx.commit();} catch {throw new WorktreeError('GitUnavailable');}} finally {await tx[Symbol.asyncDispose]();}} finally {await db.close();}
}
async function pathExists(path: string): Promise<boolean> {try {await stat(path); return true;} catch {return false;}}
export function agentCreateGitWorktree(store: AppStore, request: CreateRequest): Promise<WorktreeView> {return create(store.clone(), request);}
export function agentListGitWorktrees(store: AppStore, request: ListRequest): Promise<WorktreeView[]> {return list(store.clone(), request);}
export function agentRemoveGitWorktree(store: AppStore, request: RemoveRequest): Promise<void> {return remove(store.clone(), request);}

// Same Core bindings used by the original in-module regression tests.
export {create, list, remove};
