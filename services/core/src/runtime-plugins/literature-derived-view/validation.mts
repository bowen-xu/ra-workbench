// Original derived_view/validation.rs. Input revision reads and pure decisions retain original order.
import type {DerivedResearchViewDraft, DerivedValidationInputV1} from '@research-assistant/workbench-backend-sdk/derived-view';
import {EvidenceMatrixCellDraftSerde} from '@research-assistant/workbench-backend-sdk/evidence-matrix';
import {AiError} from '../../ai/error.mts';
import type {Connection} from '../../storage/connection.mts';
import {optional, text} from './repository.mts';
import {DerivedError} from './error.mts';
export async function validateWith<E = AiError>(sql: string, db: Connection, draft: DerivedResearchViewDraft, decide: (input: DerivedValidationInputV1) => void | Promise<void>, fromAi: (error: AiError) => E = error => error as E): Promise<void> {
  await decide({kind: 'header', draft: structuredClone(draft)}); const anchors: string[] = [];
  for (let ordinal = 0; ordinal < draft.inputs.length; ordinal++) {const input = draft.inputs[ordinal]!; await decide({kind: 'input', ordinal: BigInt(ordinal), input: structuredClone(input)}); let json; try {json = await optional(db, sql, [input.objectId, input.objectRevision, draft.projectId], row => text(row, 0));} catch (cause) {throw fromAi(AiError.fromDatabase(cause instanceof DerivedError && cause.kind === 'Database' ? cause.detail : cause));} if (json === null) throw fromAi(new AiError('InvalidInput', '派生视图输入修订不在项目范围内')); let snapshot; try {snapshot = EvidenceMatrixCellDraftSerde.decode(Buffer.from(json));} catch {throw fromAi(new AiError('InvalidInput', '矩阵单元版本存储格式无效'));} await decide({kind: 'coverage', ordinal: BigInt(ordinal), snapshot: structuredClone(snapshot)}); for (const statement of snapshot.statements) anchors.push(...statement.evidenceAnchorIds);}
  for (let ordinal = 0; ordinal < draft.items.length; ordinal++) await decide({kind: 'item', ordinal: BigInt(ordinal), viewKind: draft.viewKind, item: structuredClone(draft.items[ordinal]!), allowedAnchors: [...anchors]});
}
