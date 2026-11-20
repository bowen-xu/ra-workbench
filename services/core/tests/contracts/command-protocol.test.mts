import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeCommandReply} from '../../src/app/command-protocol.mts';
import {electronCommandPorts} from '../../src/app/electron-command-ports.mts';
import {decodeHostOperation, failure, type HostOperation} from '../../src/app/electron-protocol.mts';
import {readDictionaryAsset} from '../../src/dictionary.mts';

test('private replies preserve exact bytes and validate command/request identity', () => {
  const original = new Uint8Array([0, 128, 255, 0]);
  const value = {requestId: 'request', command: 'command', ok: true, result: {kind: 'bytes', bytes: original.subarray(1, 3)}};
  const reply = decodeCommandReply(value, 'request', 'command');
  assert.ok(reply.ok); assert.deepEqual(reply.result.bytes, new Uint8Array([128, 255]));
  original.fill(0); assert.deepEqual(reply.result.bytes, new Uint8Array([128, 255]));
  assert.throws(() => decodeCommandReply(value, 'another-request', 'command'));
  assert.throws(() => decodeCommandReply(value, 'request', 'another-command'));
  assert.throws(() => decodeCommandReply({...value, result: {kind: 'bytes', bytes: [1]}}, 'request', 'command'));
});

test('private runtime replies retain only finite diagnostics and declared error bytes', () => {
  const identity = {requestId: 'request', command: 'command', ok: false};
  const failure = {code: 'CODE', message: 'safe', phase: 'arguments', causeCode: 'JSON_WIRE_INVALID', diagnostic: {category: 'eof', line: 1, column: 2}, stack: 'PRIVATE'};
  const reply = decodeCommandReply({...identity, error: {kind: 'runtime', failure}}, 'request', 'command');
  assert.equal(JSON.stringify(reply).includes('PRIVATE'), false);
  assert.throws(() => decodeCommandReply({...identity, error: {kind: 'runtime', failure: {...failure, diagnostic: {category: 'eof', line: -1, column: 2}}}}, 'request', 'command'));
  const bytes = new TextEncoder().encode('"original"');
  assert.deepEqual(decodeCommandReply({...identity, error: {kind: 'declared', bytes}}, 'request', 'command'), {...identity, error: {kind: 'declared', bytes}});
});

test('bootstrap contexts retain the original startup cause and stable code', () => {
  const cause = Object.assign(new Error('SQLITE_CANTOPEN: synthetic store unavailable'), {code: 'SQLITE_CANTOPEN'});
  assert.deepEqual(failure(new Error('failed to build Research Assistant', {cause})), {
    code: 'SQLITE_CANTOPEN', message: 'failed to build Research Assistant: SQLITE_CANTOPEN: synthetic store unavailable',
  });
  assert.deepEqual(failure(new Error('failed to build Research Assistant', {cause: 'original startup cause'})), {
    code: 'CORE_DESKTOP_OPERATION_FAILED', message: 'failed to build Research Assistant: original startup cause',
  });
});

test('original physical command ports consume fixed assets and finite host effects', async () => {
  const operations: HostOperation[] = [];
  const ports = electronCommandPorts(async operation => {
    operations.push(decodeHostOperation(operation));
    if (operation.name === 'downloads-directory') return '/synthetic-downloads';
    if (operation.name === 'resolve-asset') return {bytes: new TextEncoder().encode('original asset'), mimeType: 'application/octet-stream', cspHeader: null};
    if (operation.name === 'reveal-items') return undefined;
    throw new Error('unexpected host operation');
  });
  assert.equal(await readDictionaryAsset(ports.dictionary, 'manifest.json'), 'original asset');
  await assert.rejects(readDictionaryAsset(ports.dictionary, '../private'), cause => cause === '无效的词库资源名称');
  assert.equal(operations.length, 1);
  assert.deepEqual(operations[0], {name: 'resolve-asset', path: '/dictionary/ecdict-v2/manifest.json', https: false});
  assert.equal(await ports.download.downloadDirectory(), '/synthetic-downloads');
  const resolver = ports.noteExport.assetResolver(); assert.equal(resolver, ports.dictionary);
  await resolver.get('resources/note-pdf-fonts/KaTeX_Main-Regular.ttf');
  await ports.attachments.revealItemsInDirectory(['/synthetic-attachment']);
  assert.deepEqual(operations.slice(-2), [{name: 'resolve-asset', path: '/resources/note-pdf-fonts/KaTeX_Main-Regular.ttf', https: false}, {name: 'reveal-items', paths: ['/synthetic-attachment']}]);
  assert.equal(ports.compile.agentCompileSynctex(), null);
  assert.throws(() => decodeHostOperation({name: 'reveal-items', paths: ['valid', 1]}));
});
