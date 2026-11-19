// Original history.rs. Human history replays a trusted server-side D/B transition, never a supplied client snapshot.
import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from '../ai/generation-policy.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import {Flow} from '../ai/structured-resource-validation/flow.mts';
import {BoundaryError, StaticHbsSources, OwnedTransaction, type HbsSources, type Outcome} from '../hbs-storage/boundary.mts';
import {Error, decode, encode, encodeOption, hash} from './index.mts';
import {HistoryDraftSerde, type HistoryDraft, type Resource} from './model.mts';
import * as repository from './repository.mts';
import * as content from './content.mts';
import * as drafts from './drafts.mts';
import * as provenance from './provenance.mts';
import {requireLegacyImported} from './legacy-guard.mts';
import {validateReviewWith} from './validation.mts';
import {ReviewRoute} from './review/boundary.mts';
import * as boundary from './review/boundary.mts';
import {SQL} from './original-sql.mts';
import {required, optional, execute, text, optionalText, boolean} from './sql-values.mts';
async function version(db: Connection, id: string, revision: bigint): Promise<Resource> {if (revision > 0n) return repository.getVersion(db, id, revision); const resource = await repository.getHeader(db, id); resource.revision = 0n; return resource;}
async function protectedFields(db: Connection, id: string, revision: bigint): Promise<string[]> {if (revision === 0n) return []; return decode(await required(db, SQL['history.rs']![0]!, [id, revision], row => text(row, 0)), repository.StringArraySerde);}
async function same(db: Connection, left: Resource, right: Resource): Promise<boolean> {
  if (!isDeepStrictEqual(left.content, right.content) || !isDeepStrictEqual(left.reviewBaseline, right.reviewBaseline) || !isDeepStrictEqual(left.reviewedFieldIds, right.reviewedFieldIds) || encode(left.templateRef) !== encode(right.templateRef) || !isDeepStrictEqual(await protectedFields(db, left.id, left.revision), await protectedFields(db, right.id, right.revision))) return false;
  for (const field of content.fields(left.content).keys()) if (!isDeepStrictEqual(await provenance.fieldSources(db, left.id, left.revision, field), await provenance.fieldSources(db, right.id, right.revision, field))) return false; return true;
}
export async function restore(policy: GenerationPolicySource, reading: PaperReadingSource, db: Connection, input: HistoryDraft): Promise<Resource> {try {return await restoreWith(new StaticHbsSources(policy, reading), db, input, ReviewRoute.Static);} catch (cause) {if (BoundaryError.isStatic(cause, (value): value is string => typeof value === 'string')) throw cause.intoStatic(); throw cause;}}
export async function restoreWith<P>(sources: HbsSources<P>, db: Connection, input: HistoryDraft, route: ReviewRoute): Promise<Resource> {
  if (!['undo', 'redo'].includes(input.direction) || input.operationRevision < 1n) throw boundary.beforeTransaction<P>(new Error('Invalid', '无效的阅读撤销重做操作'), 'validation');
  let fingerprint; try {fingerprint = hash(encode(input, HistoryDraftSerde));} catch (cause) {throw boundary.beforeTransaction<P>(cause, 'receipt');}
  let tx; try {tx = await OwnedTransaction.beginImmediate(db);} catch (cause) {throw boundary.beforeTransaction<P>(cause, 'begin');}
  let phase = 'receipt';
  try {
    let result: Outcome<readonly [Resource, boolean], Flow<Error, P>>;
    try {
      const receipt = await drafts.receipt(db, input.requestId, fingerprint);
      if (receipt !== null) {const resource = await repository.get(db, receipt.resourceId); route.history(resource); result = {ok: true, value: [resource, false]};}
      else {
        phase = 'read'; const current = await repository.get(db, input.resourceId); if (current.paperId !== null) await requireLegacyImported(db, current.paperId);
        if (current.revision !== input.expectedRevision) throw new Error('Conflict'); route.history(current);
        if (!await required(db, SQL['history.rs']![1]!, [current.id, input.operationRevision], row => boolean(row, 0))) throw new Error('Invalid', '找不到对应的人工修改或审阅回执');
        const before = await version(db, current.id, input.operationRevision - 1n), after = await version(db, current.id, input.operationRevision), [expected, target] = input.direction === 'undo' ? [after, before] : [before, after];
        if (!await same(db, current, expected)) throw new Error('Conflict');
        if (target.content !== null) {phase = 'validation'; let validation; try {validation = sources.require();} catch (cause) {throw (cause as Flow<string, P>).mapError(message => new Error('Invalid', message));} try {await validateReviewWith(validation, db, target, encode(target.content.some));} catch (cause) {throw (cause as Flow<unknown, P>).mapError(() => new Error('Invalid', '历史正文无法通过校验，当前内容已保留'));}}
        phase = 'read'; const source = await optional(db, SQL['history.rs']![2]!, [target.id, target.revision], row => optionalText(row, 0)), restored = structuredClone(target); restored.revision = current.revision + 1n;
        const protection = await protectedFields(db, target.id, target.revision); phase = 'write'; await repository.persistRevision(db, restored, 'review', source, protection);
        await execute(db, SQL['history.rs']![3]!, [current.id, restored.revision]); await execute(db, SQL['history.rs']![4]!, [current.id, target.revision, restored.revision]); await execute(db, SQL['history.rs']![5]!, [current.id, restored.revision, source]);
        phase = 'receipt'; await drafts.saveReceipt(db, {requestId: input.requestId, resourceId: restored.id, revision: restored.revision, contentHash: hash(encodeOption(restored.content))}, 'history', fingerprint, null, null);
        result = {ok: true, value: [restored, true]};
      }
    } catch (cause) {result = {ok: false, error: boundary.flow<P>(cause)};}
    return boundary.confirm(db, await boundary.settle(tx, result, phase, route.explicit()), route.explicit());
  } finally {await tx[Symbol.asyncDispose]();}
}
