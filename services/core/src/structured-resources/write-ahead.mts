// Original write_ahead.rs. Raw text and request identity become durable before JSON or domain validation.
import {randomUUID} from 'node:crypto';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import type {Connection} from '../storage/connection.mts';
import {Flow} from '../ai/structured-resource-validation/flow.mts';
import {BoundaryError, OwnedTransaction, type Outcome} from '../hbs-storage/boundary.mts';
import {Error, encode, hash} from './index.mts';
import {ValidationIssueSerde, type Draft, type WriteDraft} from './model.mts';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import * as repository from './repository.mts';
import * as transaction from './drafts/transaction.mts';
import {SQL} from './original-sql.mts';
import {required, optional, execute, text, optionalText, integer} from './sql-values.mts';
const IssuesSerde = defineSerde({kind: 'array', item: {kind: 'ref', resolve: () => ValidationIssueSerde.shape}});
export async function stage(db: Connection, input: WriteDraft, fingerprint: string): Promise<Draft> {try {return await stageWith<never>(db, input, fingerprint, false);} catch (cause) {if (BoundaryError.isStatic(cause, (value): value is string => typeof value === 'string')) throw cause.intoStatic(); throw cause;}}
export async function stageWith<P>(db: Connection, input: WriteDraft, fingerprint: string, explicit: boolean): Promise<Draft> {
  if (rustTrim(input.requestId) === '' || Buffer.byteLength(input.requestId) > 200 || Buffer.byteLength(input.content) > 8 * 1024 * 1024 || !['human', 'agent', 'migration'].includes(input.editorKind)) throw transaction.before<P>(new Error('Invalid', '写入请求身份、来源或容量无效'), 'execution');
  let tx; try {tx = await OwnedTransaction.beginImmediate(db);} catch (cause) {throw transaction.before<P>(cause, 'begin');}
  let phase = 'read';
  try {
    let result: Outcome<readonly [Draft, boolean], Flow<Error, P>>;
    try {
      const resource = await repository.get(db, input.resourceId), old = await repository.getDraft(db, resource.id, input.conversationId), prior = await optional(db, SQL['write_ahead.rs']![0]!, [input.requestId], row => [text(row, 0), text(row, 1), integer(row, 2)] as const);
      if (prior !== null) {if (prior[0] !== fingerprint) throw new Error('Invalid', '请求身份已用于不同内容'); if (old === null || old.id !== prior[1] || old.revision !== prior[2]) throw new Error('Conflict'); result = {ok: true, value: [old, false]};}
      else {
        if (input.expectedDraftRevision !== null && old?.revision !== input.expectedDraftRevision) throw new Error('Conflict');
        const pendingSource = await optional(db, SQL['write_ahead.rs']![1]!, [resource.id, input.conversationId ?? 'human'], row => optionalText(row, 0)), unchanged = old !== null && old.content === input.content && old.baseRevision === input.expectedRevision && (input.sourceSnapshotId === null || input.sourceSnapshotId === pendingSource);
        const draft: Draft = {id: old?.id ?? randomUUID(), resourceId: resource.id, baseRevision: input.expectedRevision, revision: old === null ? 1n : unchanged ? old.revision : old.revision + 1n, content: input.content, contentHash: hash(input.content), creatorConversationId: input.conversationId, errors: []};
        phase = 'write'; await execute(db, SQL['write_ahead.rs']![2]!, [draft.id, resource.id, input.conversationId ?? 'human', input.conversationId, draft.baseRevision, draft.revision, draft.content, draft.contentHash, input.sourceSnapshotId ?? pendingSource, encode(draft.errors, IssuesSerde)]);
        await execute(db, SQL['write_ahead.rs']![3]!, [input.requestId, resource.id, fingerprint, draft.id, draft.revision, input.conversationId ?? 'human']); result = {ok: true, value: [draft, true]};
      }
    } catch (cause) {result = {ok: false, error: transaction.flow<P>(cause)};}
    return transaction.confirm(db, await transaction.settle(tx, result, phase, explicit), explicit);
  } finally {await tx[Symbol.asyncDispose]();}
}
