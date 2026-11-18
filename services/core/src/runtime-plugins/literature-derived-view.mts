// Original literature_derived_view.rs. Accepted candidate writes borrow the caller's original transaction.
import {randomUUID} from 'node:crypto';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {DerivedResearchViewDraftSerde, type DerivedResearchViewDraft, type DerivedValidationInputV1, type AcceptedDerivedViewV1} from '@research-assistant/workbench-backend-sdk/derived-view';
import {AiError} from '../ai/error.mts';
import type {Connection} from '../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from './index.mts';
import {loadText} from './data.mts';
import {Inputs, Items, json as encode, write} from './literature-derived-view/repository.mts';
import {DerivedError} from './literature-derived-view/error.mts';
import {validateWith} from './literature-derived-view/validation.mts';
export * as commands from './literature-derived-view/commands.mts';
export {DerivedError}; export {DerivedSql} from './literature-derived-view/resources.mts';
export {execute} from './literature-derived-view/manual.mts'; export type {DerivedPolicy, DerivedRequest, DerivedResult} from './literature-derived-view/manual.mts';
export {listDerivedViewsFrom, saveDerivedViewFrom} from './literature-derived-view/repository.mts';
const ASSETS = [['derived-view-ai-insert.v1.sql', 'c70d4f3817c93acf1ca4f95321d76016c0abf075ee0183f3c712d78b7b981948'], ['derived-view-ai-revision.v1.sql', '36270ca687038c0983041733896acf7cae5342f9366ba4e90d10e1d16e3c7cc7'], ['derived-view-input-snapshot.v1.sql', 'f71f9c15f165e0b24845760fed2421310f22b4f6ed24a7808827f24a06ed18a5']] as const;
export class DerivedAcceptanceSql {
  private constructor(private readonly statements: readonly [string, string, string]) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<DerivedAcceptanceSql> {const statements: string[] = []; for (const [name, hash] of ASSETS) statements.push(await loadText(catalog, package_, 'literature_library', `data/${name}`, hash)); return new DerivedAcceptanceSql(statements as [string, string, string]);}
  validate<E = AiError>(db: Connection, draft: DerivedResearchViewDraft, decide: (input: DerivedValidationInputV1) => void | Promise<void>, fromAi: (error: AiError) => E = error => error as E) {return validateWith(trim(this.statements[2]), db, draft, decide, fromAi);}
  async apply<E = AiError>(tx: Connection, accepted: AcceptedDerivedViewV1, decide: (input: DerivedValidationInputV1) => void | Promise<void>, fromAi: (error: AiError) => E = error => error as E): Promise<readonly [string, bigint]> {
    await decide({kind: 'provenance', provenanceKind: accepted.provenanceKind}); const draft: DerivedResearchViewDraft = {id: null, projectId: accepted.projectId, viewKind: accepted.viewKind, title: accepted.title, scopeNote: accepted.scopeNote, inputs: structuredClone(accepted.inputs), items: structuredClone(accepted.items), reviewState: 'accepted', expectedRevision: null, changeReason: 'accepted_ai_candidate'}; await this.validate(tx, draft, decide, fromAi); const id = randomUUID();
    let inputs: string, items: string; try {inputs = encode(draft.inputs, '派生视图输入', Inputs); items = encode(draft.items, '派生视图条目', Items);} catch (cause) {if (!(cause instanceof DerivedError)) throw cause; throw fromAi(new AiError('InvalidInput', cause.message));}
    try {await write(tx, trim(this.statements[0]), [id, draft.projectId, draft.viewKind, rustTrim(draft.title), rustTrim(draft.scopeNote), inputs, items, accepted.provenanceKind, accepted.providerId, accepted.modelId, accepted.generatedAt]);} catch (cause) {throw fromAi(database(cause));}
    const snapshot = Buffer.from(encodeCanonicalJsonValue({view: writeShape(DerivedResearchViewDraftSerde.shape, draft), acceptedFrom: {candidateId: accepted.candidateId, candidateRevision: accepted.candidateRevision}})).toString(), editor = accepted.provenanceKind === 'ai_suggestion' ? 'ai' : 'human';
    try {await write(tx, trim(this.statements[1]), [randomUUID(), id, snapshot, editor]);} catch (cause) {throw fromAi(database(cause));} return [id, 1n];
  }
}
function trim(sql: string): string {return sql.replace(/\n+$/u, '');}
function database(cause: unknown): AiError {return AiError.fromDatabase(cause instanceof DerivedError && cause.kind === 'Database' ? cause.detail : cause);}
