/** Original paper_overview_docling.rs cfg(test) helpers and evidence_store.rs wrapper. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import type {AiRun, AiOverviewProfileContext, PaperAiReadingContextItem} from '../../../../src/ai/model.mts';
import type {StoredImageAsset} from '../../../../src/ai/reading-contracts.mts';
import type {DoclingStatements} from '../../../../src/ai/docling-generation-support.mts';
import {applyDoclingEvidence, DoclingEvidenceIdentity} from '../../../../src/ai/docling-generation-support.mts';
import {BoundaryError} from '../../../../src/hbs-storage/boundary.mts';
import {Flow} from '../../../../src/ai/structured-resource-validation/flow.mts';
import {AiError} from '../../../../src/ai/error.mts';

export async function persistDoclingEvidence(db: Connection, run: AiRun, items: readonly PaperAiReadingContextItem[], assets: ReadonlyMap<string, StoredImageAsset>) {
  const sql = (name: string) => readFile(join(testRepositoryRoot(), `tests/fixtures/native-resources-v1/literature/analysis-docling-evidence-${name}.v1.sql`), 'utf8');
  const statements: DoclingStatements = {existing: await sql('existing'), title: await sql('title'), bundle: await sql('bundle'), anchor: await sql('anchor'), item: await sql('item'), context: await sql('context')};
  const source = {run, items, assets};
  try {
    return await applyDoclingEvidence<never>(db, statements, source, new DoclingEvidenceIdentity(), false, (_index, _title, runId, item) => {
      try {
        let pageIndex: bigint, quote: string, context: string;
        switch (item.id) {
          case 'P1-T1': {
            assert.equal(item.pageIndex, 0); assert.deepEqual(item.regions, []); assert.notEqual(item.text, null); assert.ok(item.text !== null);
            pageIndex = 0n; quote = item.text; context = `[P1-T1] kind=text page=1 rawRef=#/texts/0 text=${quote}`; break;
          }
          case 'P1-TABLE1':
            assert.equal(item.pageIndex, 2); assert.deepEqual(item.regions, []); pageIndex = 2n; quote = 'table';
            context = '[P1-TABLE1] kind=table page=3 rawRef=#/tables/0 label=table table={"grid":[["A"]]}'; break;
          default: assert.fail(`missing authored evidence response for ${item.id}`);
        }
        return {anchorId: `docling:${runId}:${item.id}`, pageIndex, pageLabel: (pageIndex + 1n).toString(), rectsJson: '[]', quote, context};
      } catch (error) {if (error instanceof AiError) throw Flow.original(error); throw error;}
    });
  } catch (error) {if (BoundaryError.isStatic(error, (cause): cause is AiError => cause instanceof AiError)) throw error.intoStatic(); throw error;}
}
export async function insertPaperFixture(connection: Connection): Promise<void> {
  await connection.run("insert into bibliographic_items (id, item_type, title, created_at, updated_at)\n                 values ('paper', 'journalArticle', 'Paper', 'now', 'now')");
  await connection.run("insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)\n                 values (?1, 'aa/paper.pdf', 'application/pdf', 10, 'now')", ['a'.repeat(64)]);
  await connection.run("insert into attachments (id, item_id, content_sha256, display_name, created_at)\n                 values ('att', 'paper', ?1, 'paper.pdf', 'now')", ['a'.repeat(64)]);
  await connection.run("insert into docling_parse_runs\n                 (id, item_id, attachment_id, content_sha256, service_base_url, docling_status,\n                  parse_status, json_content, raw_response, created_at, finished_at)\n                 values ('parse', 'paper', 'att', ?1, 'http://127.0.0.1:5001', 'success',\n                         'success', '{}', '{}', 'now', 'now')", ['a'.repeat(64)]);
}
export async function insertRunFixture(connection: Connection, run: AiRun): Promise<void> {
  await connection.run("insert into ai_runs\n                 (id, task_kind, status, provider_id, model_id, pipeline_version, prompt_version,\n                  output_schema_version, user_goal, scope_hash, input_item_count, max_input_tokens,\n                  max_output_tokens, timeout_ms, created_at, updated_at)\n                 values (?1, 'paper_overview', 'generating', 'fixture-generation', 'fixture-v1',\n                         'pipeline', 'prompt', 1, 'goal', ?2, 1, 1000, 1000, 1000, 'now', 'now')", [run.id, run.scopeHash]);
}
export function runFixture(overviewProfile: AiOverviewProfileContext | null): AiRun {
  return {id: 'run', taskKind: 'paper_overview', status: 'generating', providerId: 'fixture-generation', modelId: 'fixture-v1', reasoningEffort: null,
    pipelineVersion: 'paper-overview-docling-runtime-v1', promptVersion: 'paper-overview-docling-context-v3', outputSchemaVersion: 1n,
    userGoal: 'goal', scopeHash: 'f'.repeat(64), inputItemCount: 1n, maxInputTokens: 64000n, maxOutputTokens: 4000n, timeoutMs: 120000n,
    cloudConsentVersion: null, cloudConsentedAt: null, cancelRequested: false, inputTokens: null, outputTokens: null, cacheHitTokens: null, cacheMissTokens: null,
    errorCode: null, errorMessage: null, createdAt: 'now', startedAt: null, finishedAt: null, updatedAt: 'now', scopeItems: [], stages: [],
    overviewRetry: null, overviewProfile, suggestionCandidateKind: null, matrixSynthesisContext: null, sharedConversationId: null, sharedRequestId: null,
    sharedTurnId: null, sharedTurnOutcome: null, sharedCandidateId: null, sharedTerminalStatus: null};
}
