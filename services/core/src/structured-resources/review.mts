// Original review.rs. Keep edits the acceptance boundary; verification remains an independently recorded human decision.
import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from '../ai/generation-policy.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import {Flow} from '../ai/structured-resource-validation/flow.mts';
import {BoundaryError, StaticHbsSources, OwnedTransaction, type HbsSources, type Outcome} from '../hbs-storage/boundary.mts';
import {Error, decode, encode, encodeOption, hash} from './index.mts';
import {ReviewDraftSerde, type Resource, type ReviewDraft} from './model.mts';
import * as content from './content.mts';
import * as drafts from './drafts.mts';
import * as repository from './repository.mts';
import * as validation from './validation.mts';
import * as boundary from './review/boundary.mts';
import {ReviewRoute, type ReviewPolicy} from './review/boundary.mts';
import {SQL} from './original-sql.mts';
import {required, optional, query, execute, text, optionalText, integer} from './sql-values.mts';
import {field, string} from './json-values.mts';
export {ReviewRoute, type ReviewPolicy};
export async function review(policy: GenerationPolicySource, reading: PaperReadingSource, db: Connection, input: ReviewDraft): Promise<Resource> {try {return await reviewWith(new StaticHbsSources(policy, reading), db, input, ReviewRoute.Static);} catch (cause) {if (BoundaryError.isStatic(cause, (value): value is string => typeof value === 'string')) throw cause.intoStatic(); throw cause;}}
export async function reviewWith<P>(sources: HbsSources<P>, db: Connection, input: ReviewDraft, route: ReviewRoute): Promise<Resource> {
  if (!['keep', 'undo', 'undoGeneration', 'verify', 'resetVerification', 'clear'].includes(input.action) || input.scope !== null && !['all', 'unreviewed'].includes(input.scope)) throw boundary.beforeTransaction<P>(new Error('Invalid', '未知审阅操作'), 'validation');
  let fingerprint; try {fingerprint = hash(encode(input, ReviewDraftSerde));} catch (cause) {throw boundary.beforeTransaction<P>(cause, 'receipt');}
  let tx; try {tx = await OwnedTransaction.beginImmediate(db);} catch (cause) {throw boundary.beforeTransaction<P>(cause, 'begin');}
  let phase = 'receipt';
  try {
    let result: Outcome<readonly [Resource, boolean], Flow<Error, P>>;
    try {
      const receipt = await drafts.receipt(db, input.requestId, fingerprint);
      if (receipt !== null) {const resource = await repository.get(db, receipt.resourceId); route.review(resource, input); result = {ok: true, value: [resource, false]};}
      else {
        phase = 'read'; const resource = await repository.get(db, input.resourceId); if (resource.revision !== input.expectedRevision) throw new Error('Conflict'); route.review(resource, input);
        if (input.action === 'clear' && (resource.kind !== 'structuredReading' || input.fieldIds !== null || input.scope !== null)) throw new Error('Invalid', '清空操作只适用于整份结构化阅读记录');
        const before = structuredClone(resource); let protectedFields = decode(await required(db, SQL['review.rs']![0]!, [resource.id], row => text(row, 0)), repository.StringArraySerde);
        const pending = [...resource.pendingFieldIds], verifying = ['verify', 'resetVerification'].includes(input.action), available = verifying ? [...content.fields(resource.content).keys()] : [...pending]; let selected = input.fieldIds === null ? [...available] : [...input.fieldIds];
        if (selected.some(id => !available.includes(id))) throw new Error('Invalid', '审阅字段已变化，请重新读取');
        if (input.scope === 'unreviewed') {
          phase = 'validation'; let policy; try {policy = sources.policyOnly();} catch (cause) {throw (cause as Flow<string, P>).mapError(message => new Error('Invalid', message));}
          const request = {resourceId: resource.id, resourceRevision: resource.revision, pendingFieldIds: selected, protectedFieldIds: [...protectedFields], reviewedFieldIds: [...resource.reviewedFieldIds]};
          try {selected = [...('selectUnreviewed' in policy ? (policy as ReviewPolicy<P>).selectUnreviewed(request) : boundary.staticUnreviewed(policy as GenerationPolicySource, request))];} catch (need) {throw Flow.need<Error, P>(need as P);}
        }
        if (input.action === 'clear') {resource.content = null; resource.reviewBaseline = null; resource.reviewedFieldIds = []; protectedFields = [];}
        else if (input.action === 'undoGeneration') {await restoreCleanGeneration(db, resource); selected = [...content.fields(resource.content).keys(), ...available];}
        else if (input.action === 'verify') {for (const id of selected) if (!resource.reviewedFieldIds.includes(id)) resource.reviewedFieldIds.push(id);}
        else if (input.action === 'resetVerification') resource.reviewedFieldIds = resource.reviewedFieldIds.filter(id => !selected.includes(id));
        else if (input.action === 'keep') resource.reviewBaseline = content.replaceFields(resource.reviewBaseline, resource.content, selected, true);
        else if (isDeepStrictEqual([...new Set(selected)].sort(), [...new Set(pending)].sort())) resource.content = structuredClone(resource.reviewBaseline);
        else resource.content = content.replaceFields(resource.content, resource.reviewBaseline, selected, false);
        if (!verifying) protectedFields = protectedFields.filter(id => !selected.includes(id));
        if (['undo', 'undoGeneration'].includes(input.action)) {
          if (resource.content !== null) {before.templateRef = structuredClone(resource.templateRef); phase = 'validation'; let validationSources; try {validationSources = sources.require();} catch (cause) {throw (cause as Flow<string, P>).mapError(message => new Error('Invalid', message));} try {await validation.validateReviewWith(validationSources, db, before, encode(resource.content.some));} catch (cause) {throw (cause as Flow<unknown, P>).mapError(() => new Error('Invalid', '无法单独撤销所选部分，否则正式内容将不符合约定格式。请使用撤销快捷键回退之前的审阅操作，再使用 Undo all。'));}}
          phase = 'read'; await restoreVerification(db, resource, selected);
        }
        phase = 'write'; resource.revision++; resource.pendingFieldIds = content.pending(resource.content, resource.reviewBaseline);
        const name = resource.content === null ? null : string(field(resource.content.some, 'name')); if (resource.kind === 'readingTemplate' && name !== null) {await execute(db, SQL['review.rs']![1]!, [resource.id, name]); resource.title = name;}
        phase = 'read'; const restoredSource = ['undo', 'undoGeneration'].includes(input.action) ? await optional(db, SQL['review.rs']![2]!, [resource.id, resource.content === null ? null : encode(resource.content.some)], row => optionalText(row, 0)) : null;
        phase = 'write'; await repository.persistRevision(db, resource, 'review', restoredSource, protectedFields);
        phase = 'receipt'; await drafts.saveReceipt(db, {requestId: input.requestId, resourceId: resource.id, revision: resource.revision, contentHash: hash(encodeOption(resource.content))}, 'review', fingerprint, null, null);
        result = {ok: true, value: [resource, true]};
      }
    } catch (cause) {result = {ok: false, error: boundary.flow<P>(cause)};}
    return boundary.confirm(db, await boundary.settle(tx, result, phase, route.explicit()), route.explicit());
  } finally {await tx[Symbol.asyncDispose]();}
}
async function restoreCleanGeneration(db: Connection, resource: Resource): Promise<void> {
  for (const revision of await query(db, SQL['review.rs']![3]!, [resource.id], row => integer(row, 0))) {const previous = await repository.getVersion(db, resource.id, revision); if (content.pending(previous.content, previous.reviewBaseline).length === 0) {resource.content = previous.content; resource.reviewBaseline = previous.reviewBaseline; resource.templateRef = previous.templateRef; resource.reviewedFieldIds = previous.reviewedFieldIds; return;}}
  resource.content = null; resource.reviewBaseline = null; resource.reviewedFieldIds = [];
}
async function restoreVerification(db: Connection, resource: Resource, ids: readonly string[]): Promise<void> {
  const current = content.fields(resource.content), versions = await query(db, SQL['review.rs']![4]!, [resource.id], row => [optionalText(row, 0), text(row, 1)] as const);
  for (const id of ids) {
    resource.reviewedFieldIds = resource.reviewedFieldIds.filter(field => field !== id); if (!current.has(id)) continue;
    for (const [raw, reviewed] of versions) {const previous = content.fields(raw === null ? null : {some: decode(raw)}), alias = id.startsWith('$retained:') ? id.slice(10) : `$retained:${id}`, key = previous.has(id) && isDeepStrictEqual(previous.get(id), current.get(id)) ? id : previous.has(alias) && isDeepStrictEqual(previous.get(alias), current.get(id)) ? alias : null; if (key !== null) {if (decode(reviewed, repository.StringArraySerde).includes(key)) resource.reviewedFieldIds.push(id); break;}}
  }
}
