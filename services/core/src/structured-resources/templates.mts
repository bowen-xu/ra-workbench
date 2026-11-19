// Original templates.rs. Template identity, idempotent creation and adoption keep original SQL and user-confirmation gates.
import {randomUUID} from 'node:crypto';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from '../ai/generation-policy.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import {BoundaryError, StaticHbsSources, OwnedTransaction, type HbsSources, type Outcome} from '../hbs-storage/boundary.mts';
import {Flow} from '../ai/structured-resource-validation/flow.mts';
import {Error, decode, encode, encodeOption, hash} from './index.mts';
import {AdoptionDraftSerde, type AdoptionDraft, type Resource} from './model.mts';
import * as repository from './repository.mts';
import * as drafts from './drafts.mts';
import * as retention from './retention.mts';
import * as legacyGuard from './legacy-guard.mts';
import * as boundary from './review/boundary.mts';
import {SQL} from './original-sql.mts';
import {required, optional, execute, text, optionalText} from './sql-values.mts';
export async function createTemplate(db: Connection, title: string, request: string, conversation: string | null): Promise<Resource> {
  if (rustTrim(title) === '' || [...title].length > 120 || rustTrim(request) === '' || Buffer.byteLength(request) > 200) throw new Error('Invalid', '模板名称或创建请求无效');
  const prior = await optional(db, SQL['templates.rs']![0]!, [request], row => [text(row, 0), optionalText(row, 1)] as const);
  if (prior !== null) {if (prior[1] !== conversation) throw new Error('Invalid', '创建请求不属于当前对话'); return repository.getHeader(db, prior[0]);}
  let tx; try {tx = await OwnedTransaction.beginUnchecked(db);} catch (cause) {throw Error.fromDatabase(cause);} const id = randomUUID();
  try {await execute(db, SQL['templates.rs']![1]!, [id, rustTrim(title)]); await execute(db, SQL['templates.rs']![2]!, [request, id, conversation]); try {await tx.commit();} catch (cause) {throw Error.fromDatabase(cause);}} finally {await tx[Symbol.asyncDispose]();}
  return repository.getHeader(db, id);
}
export function ensurePaperTemplate(db: Connection, paper: string): Promise<Resource> {return repository.findByPaper(db, paper, 'readingTemplate');}
export async function adoptTemplate(policy: GenerationPolicySource, reading: PaperReadingSource, db: Connection, input: AdoptionDraft): Promise<Resource> {try {return await adoptTemplateWith(new StaticHbsSources(policy, reading), db, input);} catch (cause) {if (BoundaryError.isStatic(cause, (value): value is string => typeof value === 'string')) throw cause.intoStatic(); throw cause;}}
export async function adoptTemplateWith<P>(sources: HbsSources<P>, db: Connection, input: AdoptionDraft): Promise<Resource> {
  let fingerprint; try {fingerprint = hash(encode(input, AdoptionDraftSerde));} catch (cause) {throw boundary.beforeTransaction<P>(cause, 'receipt');}
  let tx; try {tx = await OwnedTransaction.beginImmediate(db);} catch (cause) {throw boundary.beforeTransaction<P>(cause, 'begin');}
  let phase = 'receipt';
  try {
    let result: Outcome<readonly [Resource, boolean], Flow<Error, P>>;
    try {
      const receipt = await drafts.receipt(db, input.requestId, fingerprint);
      if (receipt !== null) result = {ok: true, value: [await repository.get(db, receipt.resourceId), false]};
      else {
        phase = 'read'; const template = await repository.getVersion(db, input.templateId, input.templateRevision);
        if (template.kind !== 'readingTemplate' || template.content === null) throw new Error('Invalid', '所选模板尚无有效内容');
        if (template.paperId !== null && template.paperId !== input.paperId) throw new Error('Invalid', '不能采用其他文献的本文模板');
        const resource = await repository.findByPaper(db, input.paperId, 'structuredReading'); await legacyGuard.requireLegacyImported(db, input.paperId);
        if (resource.revision !== input.expectedRevision) throw new Error('Conflict');
        if (!input.confirmed && (resource.templateRef !== null || resource.content !== null)) throw new Error('Invalid', '替换已有阅读内容的模板需要用户确认');
        const before = structuredClone(resource); retention.reframe(resource, template); resource.templateRef = {resourceId: template.id, revision: template.revision};
        phase = 'validation'; await retention.validateReframedWith(sources, db, before, resource);
        phase = 'write'; resource.revision++; await legacyGuard.markNoLegacy(db, input.paperId);
        const protectedFields = retention.remapKeys(resource, decode(await required(db, SQL['templates.rs']![3]!, [resource.id], row => text(row, 0)), repository.StringArraySerde));
        await repository.persistRevision(db, resource, 'human', null, protectedFields); await execute(db, SQL['templates.rs']![4]!, [resource.id, input.templateId, input.templateRevision]);
        await drafts.saveReceipt(db, {requestId: input.requestId, resourceId: resource.id, revision: resource.revision, contentHash: hash(encodeOption(resource.content))}, 'bind', fingerprint, null, null);
        result = {ok: true, value: [resource, true]};
      }
    } catch (cause) {result = {ok: false, error: boundary.flow<P>(cause)};}
    const explicit = sources.explicitSettlement(); return boundary.confirm(db, await boundary.settle(tx, result, phase, explicit), explicit);
  } finally {await tx[Symbol.asyncDispose]();}
}
