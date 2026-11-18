/** Original daemon src/tests.rs::state. No model inference is substituted. */
import assert from 'node:assert/strict';
import {Pipeline} from '../../../src/engine/pipeline.mts';
import {conversionAdapter} from '../../../src/engine-adapter.mts';
import {Lifecycle} from '../../../src/lifecycle.mts';
import {createDoclingServer, InferenceSlot} from '../../../src/service.mts';
import type {ServiceState} from '../../../src/service.mts';
import {REQUIRED_FILES, SOURCE_ENGINE_COMMIT, SOURCE_ENGINE_VERSION} from '../../../src/model-resources.mts';
import {decodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';

export async function state() {
  const pipeline = await Pipeline.new();
  return {
    token: 'fixture-token', instance: 'fixture-instance',
    model: {schemaVersion: 1 as const, engineVersion: SOURCE_ENGINE_VERSION, engineCommit: SOURCE_ENGINE_COMMIT,
      precision: 'fp32' as const, version: 'fixture', files: [...REQUIRED_FILES, 'licenses/NOTICE'].map(path => ({path, sha256: 'a'.repeat(64), sizeBytes: 1}))},
    lifecycle: new Lifecycle(1_200_000n), pipeline: conversionAdapter(pipeline),
    // The original shared permit must be the SAME owner used by the router.
    // Current production keeps this class private and creates a router-local slot:
    // retain the original dependency as an explicit central-repair gate.
    inference: new InferenceSlot(),
  };
}

export async function app(current: ServiceState) {
  const running = createDoclingServer(current);
  await new Promise<void>(resolve => running.server.listen(0, '127.0.0.1', resolve));
  const address = running.server.address();
  assert.ok(address !== null && typeof address !== 'string');
  return {...running, url: `http://127.0.0.1:${address.port}`};
}

export function auth(lease?: string, requestId?: string): Record<string, string> {
  return {'X-Api-Key': 'fixture-token', ...(lease === undefined ? {} : {'X-Docling-Lease-Id': lease}),
    ...(requestId === undefined ? {} : {'X-Docling-Request-Id': requestId})};
}

export async function responseBody(response: Response) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.ok(bytes.byteLength <= 8192);
  const value = decodeJsonValue(bytes);
  assert.ok(isJsonObject(value));
  return value;
}
