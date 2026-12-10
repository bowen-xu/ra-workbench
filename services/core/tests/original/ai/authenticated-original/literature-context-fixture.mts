/** Minimal fixed paper-context policy lookup retained for service-structured-source tests. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join as joinFixturePath} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {readShape} from '@research-assistant/workbench-backend-sdk/serde';
import {CatalogInputSerde, CatalogOutputSerde, type CatalogInput, type CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import * as context from '@research-assistant/workbench-backend-sdk/paper-context';
import {encodePayload, decodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';

export async function policyCatalog(input: CatalogInput): Promise<CatalogOutput> {
  const path = joinFixturePath(testRepositoryRoot(), 'tests/fixtures/paper-context-policy-v1/cases.json');
  const cases = decodeJsonValue(await readFile(path));
  assert.ok(Array.isArray(cases));
  for (const row of cases) {
    assert.ok(Array.isArray(row) && row.length === 2);
    const expected = readShape(CatalogInputSerde.shape, row[0]);
    if (isDeepStrictEqual(expected, input)) {
      assert.ok(row[1] !== undefined);
      return CatalogOutputSerde.decode(encodeJsonValue(row[1]));
    }
  }
  return assert.fail('missing fixed Core context policy response');
}

export async function build(input: context.PaperContextBuildInputV1) {
  const output = await policyCatalog({kind: 'preparePaperContext', input: {operation: 'build', cborBase64: encodePayload(input, context.PaperContextBuildInputV1Serde)}});
  assert.ok(output.kind === 'paperContext', 'context response');
  assert.ok(output.outcome.decision.status === 'built', 'built response');
  return decodePayload(output.outcome.decision.preparedCborBase64, context.PreparedPaperContextV1Serde);
}

export async function project(input: context.SnapshotProjectionInputV1) {
  const output = await policyCatalog({kind: 'preparePaperContext', input: {operation: 'project', cborBase64: encodePayload(input, context.SnapshotProjectionInputV1Serde)}});
  assert.ok(output.kind === 'paperContext', 'context response');
  const decision = output.outcome.decision;
  if (decision.status === 'rejected') throw decision.message;
  assert.ok(decision.status === 'projected', 'projected response');
  return decodePayload(decision.projectionCborBase64, context.SnapshotProjectionV1Serde);
}

export async function digest(input: context.SnapshotDigestInputV1): Promise<string> {
  const output = await policyCatalog({kind: 'preparePaperContext', input: {operation: 'digest', cborBase64: encodePayload(input, context.SnapshotDigestInputV1Serde)}});
  assert.ok(output.kind === 'paperContext', 'context response');
  const decision = output.outcome.decision;
  if (decision.status === 'rejected') throw decision.message;
  assert.ok(decision.status === 'digested', 'digest response');
  return decision.contextHash;
}
