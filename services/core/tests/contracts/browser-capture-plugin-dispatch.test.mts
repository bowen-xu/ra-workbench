// Generic loopback browser-capture dispatch via PluginDataService and
// `core.content-objects.commitStagedPayload` using an unseen test plugin.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CaptureRequest} from '../../src/browser-connector/request.mts';
import {
  CONNECTOR_CAPTURE_CAPABILITY,
  createPluginCaptureHandler,
  resolveCaptureProvider,
} from '../../src/app/browser-capture.mts';
import {registerStagedPayload} from '../../src/plugin-data/participants/core-content.mts';
import {fixture, sdk, start, writePackage, type Statement} from './plugin-data-fixture.mts';

const ID = 'sample-receiver';
const MIGRATIONS = [
  'create table sample_receiver__entries (id text primary key, route text not null, payload_json text, content_sha256 text);',
];
const STATEMENTS: Record<string, Statement> = {
  insert_entry: ['write', 'insert into sample_receiver__entries (id, route, payload_json, content_sha256) values (?1, ?2, ?3, ?4)', [['text', false], ['text', false], ['text', true], ['text', true]], []],
  read_entry: ['read', 'select route, payload_json, content_sha256 from sample_receiver__entries where id = ?1', [['text', false]], [['text', false], ['text', true], ['text', true]]],
};
const BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
const optText = value => value === null ? {kind: 'null', value: null} : {kind: 'text', value};
await serveBackend({
  async receive_capture({payload, write, callParticipant}) {
    if (payload.route === 'failInvalid') throw new BackendFailure('invalid_input', 'bad payload');
    if (payload.route === 'failMissing') throw new BackendFailure('not_found', 'missing parent');
    if (payload.route === 'failConflict') throw new BackendFailure('conflict', 'different digest');
    if (payload.route === 'failUnsupported') throw new BackendFailure('unsupported', 'not supported');
    if (payload.route === 'probeForeignToken') {
      await callParticipant('core.content-objects', 'commitStagedPayload', {
        stagingToken: JSON.parse(payload.payloadJson).token,
        mimeType: 'application/pdf',
      });
      return {ok: true};
    }
    let sha = null;
    if (payload.binary !== null) {
      const committed = await callParticipant('core.content-objects', 'commitStagedPayload', {
        stagingToken: payload.binary.stagingToken,
        mimeType: 'application/pdf',
      });
      sha = committed.sha256;
    }
    const id = payload.sessionId ?? 'json-session';
    await write('insert_entry', [text(id), text(payload.route), optText(payload.payloadJson), optText(sha)]);
    return {id, route: payload.route, payloadJson: payload.payloadJson, contentSha256: sha, byteSize: payload.binary?.byteSize ?? 0};
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

test('generic browser capture forwards exact JSON, stages binary payloads safely, and maps declared errors', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, ID), ID, MIGRATIONS, {
    capability: CONNECTOR_CAPTURE_CAPABILITY,
    participants: ['core.content-objects'],
    statements: STATEMENTS,
    operations: [['receive_capture', 'write']],
    backend: BACKEND,
  });
  const env = await start(t, f);
  const provider = resolveCaptureProvider(env.store);
  assert.ok(provider !== null && !(provider instanceof Error));
  assert.equal(provider.operation, 'receive_capture');
  const handler = createPluginCaptureHandler(env.service, provider);

  // 1. Exact JSON preservation (wide bigint + negative zero)
  const exactPayload = decodeJsonValue(Buffer.from('{"id":9007199254740993,"negativeZero":-0.0}'));
  const jsonResult = await handler(env.store, 'scope-a', new CaptureRequest('saveItems', exactPayload, 'sess-1', null, Buffer.alloc(0))) as Record<string, unknown>;
  assert.equal(jsonResult.id, 'sess-1');
  assert.equal(typeof jsonResult.payloadJson, 'string');
  assert.ok((jsonResult.payloadJson as string).includes('"negativeZero":-0.0'));
  assert.ok((jsonResult.payloadJson as string).includes('9007199254740993'));

  // 2. Binary payload staged without passing raw bytes through JSON IPC
  const pdfBytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(4096, 0x41)]);
  const expectedSha = createHash('sha256').update(pdfBytes).digest('hex');
  const binResult = await handler(env.store, 'scope-a', new CaptureRequest('saveStandaloneAttachment', null, 'sess-bin', {title: 'sample.pdf'}, pdfBytes)) as Record<string, unknown>;
  assert.equal(binResult.contentSha256, expectedSha);
  assert.equal(binResult.byteSize, pdfBytes.byteLength);
  const guard = await env.store.connection();
  try {
    const row = await guard.raw.get<{sha256: string; byte_size: number | bigint}>('select sha256, byte_size from content_objects where sha256 = ?1', [expectedSha]);
    assert.equal(row?.sha256, expectedSha);
    assert.equal(Number(row?.byte_size), pdfBytes.byteLength);
  } finally {
    await guard.close();
  }

  // 3. Staged token bound to package key cannot be claimed by another package
  const foreign = registerStagedPayload('f'.repeat(64), Buffer.from('%PDF-1.7\n'));
  try {
    await assert.rejects(
      async () => handler(env.store, 'scope-a', new CaptureRequest('probeForeignToken', {token: foreign.token}, 'sess-foreign', null, Buffer.alloc(0))),
      (cause: unknown) => typeof cause === 'object' && cause !== null && 'status' in cause && (cause as {status(): number}).status() === 404,
    );
  } finally {
    foreign.release();
  }

  // 4. Declared failure codes map to HTTP status codes
  for (const [route, expectedStatus, expectedCode] of [
    ['failInvalid', 400, 'invalid_input'],
    ['failMissing', 404, 'not_found'],
    ['failConflict', 409, 'capture_conflict'],
    ['failUnsupported', 501, 'unsupported'],
  ] as const) {
    await assert.rejects(
      async () => handler(env.store, 'scope-a', new CaptureRequest(route, null, null, null, Buffer.alloc(0))),
      (cause: unknown) => {
        if (typeof cause !== 'object' || cause === null || !('status' in cause) || !('response' in cause)) return false;
        const failure = cause as {status(): number; response(): Record<string, unknown>};
        return failure.status() === expectedStatus && failure.response().error === expectedCode;
      },
    );
  }
});

test('browser capture provider discovery handles absent and duplicate providers explicitly', async t => {
  const f1 = await fixture(t);
  await mkdir(f1.packages, {recursive: true});
  const empty = await start(t, f1);
  assert.equal(resolveCaptureProvider(empty.store), null);

  const f2 = await fixture(t);
  await writePackage(join(f2.packages, 'receiver-one'), 'receiver-one', [], {
    capability: CONNECTOR_CAPTURE_CAPABILITY,
    statements: {},
    operations: [['handle_one', 'write']],
    backend: BACKEND,
  });
  await writePackage(join(f2.packages, 'receiver-two'), 'receiver-two', [], {
    capability: CONNECTOR_CAPTURE_CAPABILITY,
    statements: {},
    operations: [['handle_two', 'write']],
    backend: BACKEND,
  });
  const duplicate = await start(t, f2);
  const resolved = resolveCaptureProvider(duplicate.store);
  assert.ok(resolved instanceof Error);
});
