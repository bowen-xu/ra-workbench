/** Original overview/test_sources.rs::preview: same Core policy, finite public oracle. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {Connection} from '../../../../../src/storage/connection.mts';
import type {JsonCredentialStore} from '../../../../../src/ai/credential.mts';
import type {AiTaskSpecDraft} from '../../../../../src/ai/generation-support.mts';
import {AiError} from '../../../../../src/ai/error.mts';
import {RuntimePluginCatalog} from '../../../../../src/runtime-plugins/index.mts';
import {OverviewPolicy, CaptureError} from '../../../../../src/runtime-plugins/literature-trace/service/analysis-workflow/overview/capture.mts';
import {technical} from '../../../../../src/runtime-plugins/literature-trace/service/analysis-workflow/template.mts';
import {MatrixContextSql} from '../../../../../src/runtime-plugins/literature-matrix/context.mts';
import {acceptAnalysisWorkflow} from '../../../../../src/runtime-plugins/native/package.mts';
import {catalogOracle} from '../../native/package-original-fixture.mts';
import {encodePayload, decodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {WorkflowInputV1Serde, WorkflowDecisionV1Serde} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';

export async function previewForTest(db: Connection, credentials: JsonCredentialStore, draft: AiTaskSpecDraft, catalog: RuntimePluginCatalog, key: string) {
  const policy = new OverviewPolicy();
  for (;;) {
    try {return await policy.capture(db, credentials, draft);}
    catch (cause) {
      if (!(cause instanceof CaptureError)) throw cause;
      if (cause.kind === 'Original') throw cause.detail;
      if (cause.kind === 'MatrixResources') {
        let selected;
        try {selected = await acceptAnalysisWorkflow(catalog, key);} catch (error) {throw technical(error);}
        try {policy.matrixSql = await MatrixContextSql.load(catalog, selected);} catch {throw new AiError('TemporaryUnavailable');}
        continue;
      }
      const input = cause.detail; assert.ok(input !== undefined && !(input instanceof AiError));
      let encoded;
      try {encoded = encodePayload(input, WorkflowInputV1Serde);} catch {throw new AiError('TemporaryUnavailable');}
      const output = await catalogOracle(catalog, key, {kind: 'decideAnalysisWorkflow', input: {cborBase64: encoded}});
      if (output.kind !== 'analysisWorkflow') throw new AiError('TemporaryUnavailable');
      let decision;
      try {decision = decodePayload(output.outcome.decisionCborBase64, WorkflowDecisionV1Serde);} catch {throw new AiError('TemporaryUnavailable');}
      policy.record(input, decision, {packageKey: key, instanceId: 'canonical-pure-fixture', nativeRequestId: randomUUID()});
    }
  }
}
