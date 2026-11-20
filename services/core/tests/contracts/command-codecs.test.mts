// Compatibility cases from the frozen c54f796 Rust declarations; no domain I/O.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ContextConfigurationIntent, ContextConfigurationSeedIntent} from '../../src/data-interface/sql-immediate/context-configuration.mts';
import {ContextConfigurationEnvironmentRequestSerde, ContextConfigurationIntentSerde, ContextConfigurationSeedIntentSerde} from '../../src/data-interface/sql-immediate/context-configuration.wire.mts';
import {FinishSteeringHandoff, FinishSteeringHandoffSerde} from '../../src/data-interface/sql-immediate/steering-handoff-finish.mts';
import {SteeringHandoffIntent} from '../../src/data-interface/sql-immediate/steering-handoff.mts';
import {ReorderFavoritesSerde} from '../../src/notes/favorites.mts';
import {NavigationCommitSerde} from '../../src/notes/navigation.mts';
import {NoteAssetImportRequestSerde, NoteAssetSerde} from '../../src/notes/assets.mts';
import {NoteExportRequestSerde, NoteExportReportSerde} from '../../src/notes/transfer.mts';
import {PrepareRequest, PrepareRequestSerde} from '../../src/ai/paper-reading-contracts.mts';
import {SourceSerde, SelectionSerde, PreviewSerde} from '../../src/agent/skills/import.mts';

const operation = '20000000-0000-4000-8000-000000000001';
const conversation = '20000000-0000-4000-8000-000000000002';
const epoch = '20000000-0000-4000-8000-000000000003';
const nil = '00000000-0000-0000-0000-000000000000';
const bytes = (value: string): Uint8Array => Buffer.from(value);
const seed = `{"operationId":"${operation}","conversationId":"${conversation}","expectedEpoch":"${epoch}"}`;

test('configuration wire restores classes, UUID normalization and exact signed revisions', () => {
  const decoded = ContextConfigurationSeedIntentSerde.decode(bytes(seed.replaceAll('-', '')));
  assert.ok(decoded instanceof ContextConfigurationSeedIntent);
  assert.equal(decoded.operationId, operation);
  assert.deepEqual(decoded.clone().identity(), decoded.identity());
  for (const revision of ['-9223372036854775808', '9223372036854775807']) {
    const request = ContextConfigurationIntentSerde.decode(bytes(seed.slice(0, -1) + `,"expectedRevision":${revision},"state":{"v":18446744073709551615}}`));
    assert.ok(request instanceof ContextConfigurationIntent);
    assert.equal(request.expectedRevision, BigInt(revision));
    assert.equal(Buffer.from(ContextConfigurationIntentSerde.encode(request)).toString(), seed.slice(0, -1) + `,"expectedRevision":${revision},"state":{"v":18446744073709551615}}`);
    // Deserialize accepted these i64 values originally; admission remains the domain owner's job.
    assert.throws(() => request.identity());
  }
  for (const revision of ['9223372036854775808', '-9223372036854775809', '1.5', '"1"']) {
    assert.throws(() => ContextConfigurationIntentSerde.decode(bytes(seed.slice(0, -1) + `,"expectedRevision":${revision},"state":null}`)));
  }
});

test('configuration fields remain required and reject unknown fields before domain validation', () => {
  assert.throws(() => ContextConfigurationSeedIntentSerde.decode(bytes(seed.slice(0, -1) + ',"unexpected":true}')));
  assert.throws(() => ContextConfigurationSeedIntentSerde.decode(bytes(`{"operationId":"${operation}","conversationId":"${conversation}"}`)));
  assert.throws(() => ContextConfigurationEnvironmentRequestSerde.decode(bytes(`{"operationId":"invalid","conversationId":"${conversation}"}`)));
  const decoded = ContextConfigurationSeedIntentSerde.decode(bytes(seed.replace(operation, nil)));
  assert.equal(decoded.operationId, nil);
  assert.throws(() => decoded.identity());
});

const intent = `{"operationId":"${operation}","conversationId":"${conversation}","turnId":"${operation}","steeringInputId":"${conversation}","queueInputId":"${epoch}","expectedRevision":1,"expectedEpoch":null,"scope":{"kind":"context"},"queueIndex":255,"queuePaused":false,"inputPaused":true,"origin":null,"text":"steer"}`;
test('finish handoff reconstructs nested methods and keeps the original persisted intent bytes', () => {
  const value = FinishSteeringHandoffSerde.decode(bytes(`{"intent":${intent},"expectedEpoch":"${epoch}"}`));
  assert.ok(value instanceof FinishSteeringHandoff);
  assert.ok(value.intent instanceof SteeringHandoffIntent);
  const expected = intent.slice(0, -1) + ',"userInput":[]}';
  assert.equal(value.intent.encoded(), expected);
  assert.equal(Buffer.from(FinishSteeringHandoffSerde.encode(value)).toString(), `{"intent":${expected},"expectedEpoch":"${epoch}"}`);
  assert.equal(value.operationId(), value.identity().operationId);
  assert.equal(value.intent.identity().fingerprint.length, 32);
  assert.deepEqual(SteeringHandoffIntent.decode(expected).identity(), value.intent.identity());
});

test('handoff integer widths, nested unknown fields and defaults retain their original boundaries', () => {
  for (const changed of [intent.replace('255', '256'), intent.replace('255', '-1'),
    intent.replace('"expectedRevision":1', '"expectedRevision":-1'),
    intent.replace('"kind":"context"', '"kind":"context","unexpected":true'),
    intent.slice(0, -1) + ',"userInput":null}']) {
    assert.throws(() => FinishSteeringHandoffSerde.decode(bytes(`{"intent":${changed},"expectedEpoch":"${epoch}"}`)));
  }
  assert.throws(() => FinishSteeringHandoffSerde.decode(bytes(`{"intent":${intent},"expectedEpoch":"${epoch}","unexpected":true}`)));
});

test('note navigation keeps string IDs, required lists and strict request boundaries', () => {
  assert.deepEqual(ReorderFavoritesSerde.decode(bytes('{"pageIds":["not-a-uuid"],"expectedPageIds":[]}')), {pageIds: ['not-a-uuid'], expectedPageIds: []});
  assert.throws(() => ReorderFavoritesSerde.decode(bytes('{"pageIds":[],"expectedPageIds":[],"extra":true}')));
  assert.throws(() => ReorderFavoritesSerde.decode(bytes('{"pageIds":[]}')));
  const navigation = '{"documents":[],"expectedFavoriteIds":[],"favoriteIds":[]}';
  assert.deepEqual(NavigationCommitSerde.decode(bytes(navigation)), {documents: [], expectedFavoriteIds: [], favoriteIds: []});
  assert.throws(() => NavigationCommitSerde.decode(bytes(navigation.replace('"documents":[]', '"documents":[{}]'))));
  assert.throws(() => NavigationCommitSerde.decode(bytes(navigation.slice(0, -1) + ',"extra":true}')));
});

test('asset Vec<u8> rejects invalid elements and serializes only the exact byte view', () => {
  const input = '{"displayName":"image","mimeType":"image/png","bytes":[0,128,255],"legacy":true}';
  const request = NoteAssetImportRequestSerde.decode(bytes(input));
  assert.deepEqual(request.bytes, new Uint8Array([0, 128, 255]));
  for (const invalid of ['[-1]', '[256]', '[1.5]', '["1"]', 'null', '{}']) {
    assert.throws(() => NoteAssetImportRequestSerde.decode(bytes(input.replace('[0,128,255]', invalid))));
  }
  const storage = new Uint8Array([99, 0, 128, 255, 99]);
  assert.equal(Buffer.from(NoteAssetImportRequestSerde.encode({...request, bytes: storage.subarray(1, 4)})).toString(), input.replace(',"legacy":true', ''));
  assert.deepEqual(NoteAssetImportRequestSerde.decode(bytes(input.replace('[0,128,255]', '[]'))).bytes, new Uint8Array());
  assert.equal(Buffer.from(NoteAssetSerde.encode({id: 'hash', displayName: 'image', mimeType: 'image/png', byteSize: 18446744073709551615n})).toString(), '{"id":"hash","displayName":"image","mimeType":"image/png","byteSize":18446744073709551615}');
});

test('note export permits legacy extra fields while retaining required nested file fields and usize results', () => {
  const request = NoteExportRequestSerde.decode(bytes('{"targetDirectory":"/export","folderName":"notes","manifestJson":"{}","files":[{"relativePath":"note.md","contents":"text","extra":true}],"assets":[{"id":"hash","relativePath":"assets/hash","extra":true}],"extra":true}'));
  assert.deepEqual(request.files, [{relativePath: 'note.md', contents: 'text'}]);
  assert.deepEqual(request.assets, [{id: 'hash', relativePath: 'assets/hash'}]);
  assert.throws(() => NoteExportRequestSerde.decode(bytes('{"targetDirectory":"/export","folderName":"notes","manifestJson":"{}","files":[{"relativePath":"note.md"}],"assets":[]}')));
  assert.equal(Buffer.from(NoteExportReportSerde.encode({folderName: 'notes', fileCount: 9007199254740993n, assetCount: 0n})).toString(), '{"folderName":"notes","fileCount":9007199254740993,"assetCount":0}');
});

test('paper preparation restores validate(), defaults image assets and defers domain validation', () => {
  const request = PrepareRequestSerde.decode(bytes('{"paperId":"paper","attachmentIds":["attachment"]}'));
  assert.ok(request instanceof PrepareRequest);
  assert.deepEqual(request.imageAssets, []);
  assert.doesNotThrow(() => request.validate());
  const invalid = PrepareRequestSerde.decode(bytes('{"paperId":"","attachmentIds":[]}'));
  assert.throws(() => invalid.validate());
  for (const extra of [',"imageAssets":null', ',"imageAssets":[{"contextItemId":"item","dataUrl":"url","extra":true}]', ',"extra":true']) {
    assert.throws(() => PrepareRequestSerde.decode(bytes('{"paperId":"paper","attachmentIds":[]' + extra + '}')));
  }
});

test('skill import keeps the original tagged variants, ref spelling, optional nulls and UUID output', () => {
  assert.deepEqual(SourceSerde.decode(bytes('{"kind":"git","url":"https://example.invalid/repo"}')), {kind: 'git', url: 'https://example.invalid/repo', ref: null, subdirectory: null});
  assert.deepEqual(SourceSerde.decode(bytes('{"kind":"local","directory":"./skills"}')), {kind: 'local', directory: './skills'});
  for (const value of ['{"kind":"git","url":"url","reference":"main"}', '{"kind":"local","directory":"path","ref":"main"}', '{"kind":"unknown"}']) {
    assert.throws(() => SourceSerde.decode(bytes(value)));
  }
  assert.deepEqual(SelectionSerde.decode(bytes('{"sourceId":"skill"}')), {sourceId: 'skill', expectedExistingRevision: null});
  assert.throws(() => SelectionSerde.decode(bytes('{"sourceId":"skill","extra":true}')));
  const preview = {importId: operation.replaceAll('-', ''), candidates: [{sourceId: 'skill', name: 'Skill', revision: 'v1', existingRevision: null}], resolvedCommit: null};
  assert.equal(Buffer.from(PreviewSerde.encode(preview)).toString(), `{"importId":"${operation}","candidates":[{"sourceId":"skill","name":"Skill","revision":"v1","existingRevision":null}],"resolvedCommit":null}`);
});
