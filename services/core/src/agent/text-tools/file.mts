// Authorized execution-copy file backend. Receipt replay precedes CAS and every physical mutation.
import { createHash } from 'node:crypto';
import type { AppStore } from '../../storage/index.mts';
import type { Connection } from '../../storage/connection.mts';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { TextChangeSerde, type TextBackend, type TextChange, type TextSnapshot, type TargetResult } from '@research-assistant/agent-core/text-patch/backend';
import * as address from '@research-assistant/agent-core/text-patch/address';
import { validatePath } from '@research-assistant/agent-core/workspace';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue, decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { WorkspaceLease, TextPatchOperation } from '../workspace.mts';
import type { Binding, ConfirmedWorkspace } from '../repository/execution-workspaces.mts';
import * as executionWorkspaces from '../repository/execution-workspaces.mts';
import type { WorkspaceSubmissionReceipt } from '../workspace-submission.mts';
import { confirmSubmissionWorkspace } from '../workspace-scope.mts';
import { WorkspaceScope, type OwnedWorkspaceScope } from '../workspace-resources.mts';
import * as permissions from '../context-session/permissions.mts';
import * as groupScope from '../context-session/group-scope.mts';
import { observeDirectoryMemberOwners, type OwnershipAnswers } from '../context-session/ownership-questions.mts';
import type { Resource } from '../context-session/sources.mts';
import { observeAddressRoots, type AddressRootAnswers } from '../context-session/note-target-questions.mts';
import type { FileWorkspaceHandle } from './file-workspace.mts';
import * as addresses from './addresses.mts';
import * as journal from './journal.mts';
import * as patchJournal from './patch-journal.mts';
import * as owner from './file/owner.mts';
import * as legacy from './legacy.mts';
import { TargetsSerde } from './note/receipt.mts';
import { TEXT_SQL } from './original-sql.mts';
import { field, jsonText } from './json.mts';

export type WorkspaceGrant = {
  kind: 'Original';
} | {
  kind: 'Generation';
  generation: number;
  predecessor: string;
};
const ChangesSerde = defineSerde<readonly TextChange[]>({ kind: 'array', item: TextChangeSerde.shape });

function changePaths(changes: readonly TextChange[]): string[] {
  return changes.flatMap(change => change.destination === null ? [change.path] : [change.path, change.destination]);
}

function candidateRelativePaths(scope: Resource, paths: readonly string[]): string[] {
  const prefix = `workspace/${scope.resourceId}/`;
  const result: string[] = [];
  for (const raw of paths) {
    if (raw.startsWith(prefix)) {
      result.push(raw.slice(prefix.length));
    } else if (raw.startsWith('source://')) {
      try {
        const parts = address.parse(raw);
        if (parts.length >= 3 && parts[1] === scope.resourceId) {
          result.push(parts.slice(2).join('/'));
        }
      } catch {
        // Invalid addresses are rejected in pathIn.
      }
    }
  }
  return result;
}

export class FileBackend implements TextBackend {
  constructor(readonly store: AppStore, readonly record: SubmissionRecord, public scope: OwnedWorkspaceScope | null = null, readonly workspace: FileWorkspaceHandle = null) { }
  clone() {
    return new FileBackend(this.store, this.record, this.scope, this.workspace);
  }
  async receipt() {
    const confirmed = await confirmSubmissionWorkspace({ store: this.store }, this.record);
    const db = await this.store.connection();
    try {
      return await this.receiptIn(db.raw, confirmed);
    } finally {
      await db.close();
    }
  }
  async receiptIn(db: Connection, confirmed: ConfirmedWorkspace): Promise<WorkspaceSubmissionReceipt> {
    const found = await executionWorkspaces.readForReview(db, this.record.conversation_id, this.record.request_id, confirmed);
    if (!found)
      throw new Error('no approved execution workspace');
    const [binding] = found;
    if (binding.turn_id !== this.record.turn_id || binding.context_snapshot_id !== this.record.context_snapshot_id) {
      throw new Error('workspace binding changed');
    }
    return {
      conversation_id: this.record.conversation_id,
      request_id: this.record.request_id,
      resource_id: binding.resource_id,
    };
  }
  private async observeScopeMembers(paths: readonly string[]): Promise<OwnershipAnswers | undefined> {
    if (this.scope !== null || this.store.workspaceResourceSource() !== null) return undefined;
    const scope = permissions.workspaceScope(this.record);
    if (scope === null) return undefined;
    const candidates = candidateRelativePaths(scope, paths);
    if (candidates.length === 0) return undefined;
    return observeDirectoryMemberOwners(this.store, scope, candidates);
  }
  async pathIn(db: Connection, path: string, write: boolean, confirmed: ConfirmedWorkspace, addressRoots?: AddressRootAnswers, ownership?: OwnershipAnswers) {
    const receipt = await this.receiptIn(db, confirmed);
    const prefix = `workspace/${receipt.resource_id}/`;
    let relative: string;
    if (path.startsWith('source://')) {
      const target = await addresses.resolve(db, this.record, path, undefined, undefined, addressRoots);
      if (target.kind !== 'File')
        throw new Error('source is not a project file');
      if (target.project !== receipt.resource_id) {
        throw new Error('project is not registered for this submission');
      }
      relative = target.path;
    } else {
      if (!path.startsWith(prefix)) {
        throw new Error('workspace is not registered for this submission');
      }
      relative = path.slice(prefix.length);
    }
    validatePath(relative);
    let allowed: boolean;
    const scope = permissions.workspaceScope(this.record);
    if (scope !== null) {
      const stored = this.store.workspaceResourceSource();
      const source = this.scope !== null ? WorkspaceScope.Native(this.scope) : stored === null ? null : WorkspaceScope.Static(stored);
      allowed = await groupScope.pathAccessWithScope(scope, relative, write, source, ownership);
    } else {
      const paths = write ? permissions.workspacePaths(this.record) : permissions.selectedWorkspacePaths(this.record);
      allowed = paths === null || paths.has(relative);
    }
    if (!allowed)
      throw new Error('file is outside the selected access scope');
    return relative;
  }
  async preflightIn(db: Connection, lease: WorkspaceLease, changes: readonly TextChange[], confirmed: ConfirmedWorkspace, addressRoots?: AddressRootAnswers, ownership?: OwnershipAnswers) {
    const paths: [string, string | null][] = [];
    for (const change of changes) {
      paths.push([
        await this.pathIn(db, change.path, true, confirmed, addressRoots, ownership),
        change.destination === null ? null : await this.pathIn(db, change.destination, true, confirmed, addressRoots, ownership),
      ]);
    }
    for (const [index, change] of changes.entries()) {
      const [relative, destination] = paths[index]!;
      if (await lease.readText(relative) !== (change.before?.text ?? null)) {
        throw new Error('file changed or creation target already exists');
      }
      if (destination !== null && await lease.readText(destination) !== null) {
        throw new Error('move destination exists');
      }
    }
    return paths;
  }
  async read(path: string, _saved: boolean, remember: boolean): Promise<TextSnapshot> {
    const addressRoots = await observeAddressRoots(this.store, [path]);
    const ownership = await this.observeScopeMembers([path]);
    return this.withLease(async (backend, db, lease, _expected, _grant, scope) => {
      const relative = await backend.pathIn(db, path, false, scope, addressRoots, ownership);
      const text = await lease.readText(relative);
      if (text === null)
        throw new Error('file does not exist');
      const snapshot = {
        path,
        name: relative.split('/').at(-1) ?? null,
        version: 'sha256:' + createHash('sha256').update(text).digest('hex'),
        text,
      };
      if (remember)
        await journal.remember(db, backend.record, snapshot);
      return snapshot;
    });
  }
  async preflight(changes: readonly TextChange[]) {
    const paths = changePaths(changes);
    const addressRoots = await observeAddressRoots(this.store, paths);
    const ownership = await this.observeScopeMembers(paths);
    await this.withLease(async (backend, db, lease, _expected, _grant, scope) => {
      await backend.preflightIn(db, lease, changes, scope, addressRoots, ownership);
    });
  }
  async commit(requestId: string, changes: TextChange[]): Promise<TargetResult[]> {
    try {
      const result = await this.query(requestId);
      if (result !== null)
        return result;
    } catch (cause) {
      return patchJournal.unknownChanges(changes, patchJournal.unavailableReceipt(this.record, requestId, cause instanceof Error ? cause.message : String(cause)));
    }
    const paths = changePaths(changes);
    const addressRoots = await observeAddressRoots(this.store, paths);
    const ownership = await this.observeScopeMembers(paths);
    const input = new TextDecoder().decode(ChangesSerde.encode(changes));
    return this.withLease(async (backend, db, lease, _expected, _grant, scope) => {
      let prior;
      try {
        prior = await journal.lookupSql(db, backend.record.conversation_id, requestId, input);
      } catch (cause) {
        if (cause instanceof journal.BeginFailure) {
          if (cause.uncertain()) {
            const detail = cause.detail(backend.record.conversation_id, backend.record.request_id, requestId);
            patchJournal.targetIdentity(detail, backend.record, requestId);
            return patchJournal.unknownChanges(changes, detail);
          }
          throw new Error(cause.targetMessage(backend.record, requestId));
        }
        throw cause;
      }
      if (prior !== null) {
        if (field(prior, 'status') !== 'unknown') {
          try {
            return TargetsSerde.decode(encodeJsonValue(field(prior, 'targets') ?? null));
          } catch {
            throw new Error('invalid file receipt');
          }
        }
        return patchJournal.unknownChanges(changes, patchJournal.unavailableReceipt(backend.record, requestId, null));
      }
      const resolvedPaths = await backend.preflightIn(db, lease, changes, scope, addressRoots, ownership);
      try {
        await journal.insertSql(db, backend.record.conversation_id, requestId, input);
      } catch (cause) {
        throw new Error(cause instanceof journal.BeginFailure ? cause.targetMessage(backend.record, requestId) : String(cause));
      }
      const results: TargetResult[] = [];
      for (const [index, change] of changes.entries()) {
        const [relative, destination] = resolvedPaths[index]!;
        const name = relative.split('/').at(-1) ?? null;
        const operations: TextPatchOperation[] = [{
            path: relative,
            before: change.before?.text ?? null,
            after: change.after,
          }];
        if (destination !== null) {
          operations[0] = { ...operations[0]!, after: null };
          operations.push({
            path: destination,
            before: null,
            after: change.after,
          });
        }
        let status: 'applied' | 'unknown' = 'applied';
        try {
          await lease.applyTextOperations(operations);
        } catch {
          status = 'unknown';
        }
        results.push({
          path: change.path,
          status,
          message: status === 'applied' ? 'Authorized execution copy updated; formal delivery remains separate.' : 'File operation did not confirm completion; inspect original source and destination before retry.',
          changeId: null,
          generation: null,
          name,
        });
        try {
          await journal.recordSql(db, backend.record.conversation_id, requestId, { targets: decodeJsonValue(TargetsSerde.encode(results)) }, false);
        } catch (cause) {
          patchJournal.uncertainTargets(results, patchJournal.targetDiagnostic(backend.record, requestId, 'target-progress', cause));
          return results;
        }
      }
      try {
        await journal.recordSql(db, backend.record.conversation_id, requestId, { targets: decodeJsonValue(TargetsSerde.encode(results)) }, !results.some(result => result.status === 'unknown'));
      } catch (cause) {
        patchJournal.uncertainTargets(results, patchJournal.targetDiagnostic(backend.record, requestId, 'target-terminal', cause));
      }
      return results;
    });
  }
  async query(requestId: string): Promise<TargetResult[] | null> {
    let db;
    try {
      db = await this.store.connection();
    } catch (cause) {
      throw new Error(jsonText(patchJournal.queryOwnerDiagnostic(this.record, requestId, cause)));
    }
    try {
      let row;
      try {
        row = await db.raw.get(TEXT_SQL['file.rs:query'][0], [this.record.conversation_id, requestId]);
      } catch (cause) {
        throw new Error(jsonText(patchJournal.targetDiagnostic(this.record, requestId, 'target-query', cause)));
      }
      if (!row)
        return null;
      try {
        const results = TargetsSerde.decode(encodeJsonValue(field(decodeJsonValue(Buffer.from(String(row.results_json))), 'targets') ?? null));
        if (results.length !== 0)
          return results;
      } catch { }
      throw new Error(jsonText(patchJournal.unavailableReceipt(this.record, requestId, null)));
    } finally {
      await db.close();
    }
  }
  deliveryBinding() {
    return owner.deliveryBinding(this);
  }
  withLease<T>(operation: (backend: FileBackend, db: Connection, lease: WorkspaceLease, expected: Binding, grant: WorkspaceGrant, scope: ConfirmedWorkspace) => Promise<T>) {
    return owner.withLease(this, operation);
  }
  changesEmpty() {
    return owner.changesEmpty(this);
  }
  sealForDelivery() {
    return owner.sealForDelivery(this);
  }
  legacy(call: import('@research-assistant/agent-core/model').ToolCall) {
    return legacy.legacy(this, call);
  }
}
