import type {MutableDto} from '../../serde-value.mts';
/** Entire original candidate_test_fixture.rs helper, c54f796; no current Agent turn. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {decodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {JsonCredentialStore} from '../../../../src/ai/credential.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import type {AiTaskSpecDraft} from '../../../../src/ai/model.mts';
export interface PreparedCandidate {readonly kind: string; readonly canonicalJson: string}
import {resolveTaskScope, scopeHash, validateTaskBeforePolicy, validateFixedTaskScope} from '../../../../src/ai/run-repository.mts';
import {json} from '../provider-original/fixture.mts';
export {json};
export async function insertSelectionSource(connection: Connection): Promise<readonly [string, string]> {
  const hash = 'c'.repeat(64);
  await connection.exec("insert into research_projects (id, title, summary, created_at)\n         values ('project-ai', 'AI project', '', 'now');\n         insert into note_pages (id, title, status, position, created_at, updated_at)\n         values ('page-ai', 'Grounded Source', 'active', 0, 'now', 'now');\n         insert into project_note_pages (project_id, page_id, added_at)\n         values ('project-ai', 'page-ai', 'now');");
  await connection.run("insert into note_blocks\n         (id, page_id, scope_kind, block_type, content_json, plain_text, created_at, updated_at)\n         values ('anchor-ai', 'page-ai', 'page', 'paragraph', '{}', 'Sparse gating activates a subset of experts.', 'now', 'now')", []);
  return ['anchor-ai', hash];
}
export function selectionPayload(firstStatement: string): JsonValue {
  return {kind: 'selection_explanation_v1', schemaVersion: 1n, statements: [
    {id: 's1', text: firstStatement, epistemicRole: 'source_paraphrase', evidenceItemIds: ['ev-quote']},
    {id: 's2', text: '上下文提供额外限定。', epistemicRole: 'synthesis', evidenceItemIds: ['ev-quote', 'ev-context']}], uncertainties: ['局部选区可能遗漏全文限定。']};
}
export class TestDirectory implements AsyncDisposable {
  private constructor(readonly path: string) {}
  static async new(): Promise<TestDirectory> {const path = join(tmpdir(), `research-assistant-review-${randomUUID()}`); await mkdir(path); return new TestDirectory(path);}
  credentials(): JsonCredentialStore {return JsonCredentialStore.fromPath(join(this.path, 'credentials.json'));}
  async [Symbol.asyncDispose](): Promise<void> {await rm(this.path, {recursive: true, force: true});}
}
export async function database() {const connection = await openFixtureConnection(); await migrate(connection); return connection;}
export function selectionDraft(anchorId: string): MutableDto<AiTaskSpecDraft> {
  return {taskKind: 'selection_explanation', providerId: 'fixture-generation', modelSelection: null, userGoal: '解释选区概念', pipelineVersion: 'selection-runtime-v1', promptVersion: 'selection-quote-first-v1',
    outputSchemaVersion: 1n, maxInputTokens: 4096n, maxOutputTokens: 1024n, timeoutMs: 5000n, scopeItems: [{itemKind: 'note', objectId: anchorId, parentObjectId: null, contentSha256: null, objectRevision: null}],
    overviewFields: [], overviewProfileSelectionRevision: null, templateRef: null, suggestionCandidateKind: null, matrixSynthesisContext: null,
    baseCandidateId: null, baseCandidateRevision: null, confirmedScopeHash: null, cloudConsentVersion: null};
}
export async function preview(db: Connection, credentials: JsonCredentialStore, draft: AiTaskSpecDraft) {
  validateTaskBeforePolicy(draft); assert.ok(['provider_diagnostic', 'selection_explanation'].includes(draft.taskKind));
  assert.equal(draft.suggestionCandidateKind, null); assert.equal(draft.matrixSynthesisContext, null);
  const scope = await resolveTaskScope(db, credentials, draft); validateFixedTaskScope(draft.taskKind, scope.items);
  const hash = scopeHash(draft, scope.items, null, null, null); return scope.intoPreview(draft, hash, null, null, []);
}
