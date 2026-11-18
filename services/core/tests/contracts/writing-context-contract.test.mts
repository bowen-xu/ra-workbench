import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {ContextInputSerde, ContextDecisionSerde, type ContextInput, type ContextDecision, type WritingContextFile} from '@research-assistant/workbench-backend-sdk/writing-context';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {CheckpointRecord, CheckpointWrite, CheckpointPlan} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
import {matchesContext} from '../../src/runtime-plugins/writing-projects/context/response.mts';
import {planMatches} from '../../src/runtime-plugins/writing-projects/files/checkpoints/decisions.mts';

const manuscriptId = '00000000-0000-0000-0000-000000000001', bufferRevision = '00000000-0000-0000-0000-000000000002';
const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
type MaterialInput = Extract<ContextInput, {phase: 'materialize'}>;
type MaterialDecision = Extract<ContextDecision, {phase: 'materialized'}>;
function material(options: {disk?: string; buffer?: WritingContextFile['buffer']; selection?: WritingContextFile['selection']; usedBytes?: bigint} = {}): {input: MaterialInput; decision: MaterialDecision} {
  const disk = options.disk ?? '磁盘正文 🧪', full = options.buffer?.text ?? disk, relativePath = '章节/main.tex';
  const input: MaterialInput = {phase: 'materialize', manuscriptId, disk, diskHash: hash(disk), usedBytes: options.usedBytes ?? 0n,
    file: {relativePath, expectedDiskSha256: hash(disk), buffer: options.buffer ?? null, selection: options.selection ?? null}};
  const anchor = {manuscriptId, diskSha256: input.diskHash, bufferRevision: input.file.buffer?.revision ?? null,
    startUtf16: input.file.selection?.startUtf16 ?? null, endUtf16: input.file.selection?.endUtf16 ?? null};
  const decision: MaterialDecision = {phase: 'materialized', usedBytes: input.usedBytes + BigInt(Math.max(Buffer.byteLength(disk), Buffer.byteLength(full))),
    source: {sourceId: `writing:${hash(`${manuscriptId}/${relativePath}`)}`, kind: 'manuscript', resourceId: relativePath,
      revision: `sha256:${hash(full)}`, text: full, anchor: Buffer.from(encodeCanonicalJsonValue(anchor)).toString()}};
  return {input, decision};
}

test('same public SDK phase contracts match every original context response pair', () => {
  const {input: materialInput, decision: materialDecision} = material();
  const file: WritingContextFile = {relativePath: 'main.tex', expectedDiskSha256: 'a'.repeat(64), buffer: null, selection: null}, request = {manuscriptId, files: [file]};
  const pairs: readonly (readonly [ContextInput, ContextDecision])[] = [
    [{phase: 'validate', request}, {phase: 'validated'}], [{phase: 'project', manuscriptId, rows: {rows: []}}, {phase: 'projectAccepted'}],
    [{phase: 'registered', relativePath: file.relativePath, files: []}, {phase: 'registered'}],
    [{phase: 'currentFile', manuscriptId, relativePath: file.relativePath, rows: {rows: [[{kind: 'text', value: file.expectedDiskSha256}]]}}, {phase: 'currentFile', request}],
    [materialInput, materialDecision],
  ];
  for (const [index, [input, decision]] of pairs.entries()) {
    const decoded = ContextInputSerde.decode(ContextInputSerde.encode(input)), response = ContextDecisionSerde.decode(ContextDecisionSerde.encode(decision));
    assert.equal(matchesContext(decoded, response), true);
    assert.equal(matchesContext(decoded, {phase: 'rejected', reason: 'unavailable'}), true);
    for (const [other, [, mismatched]] of pairs.entries()) if (other !== index) assert.equal(matchesContext(decoded, mismatched), false);
  }
});

test('current-file matching retains exact project, path and first-row disk basis', () => {
  const file: WritingContextFile = {relativePath: 'main.tex', expectedDiskSha256: 'a'.repeat(64), buffer: null, selection: null};
  const input: Extract<ContextInput, {phase: 'currentFile'}> = {phase: 'currentFile', manuscriptId, relativePath: file.relativePath, rows: {rows: [[{kind: 'text', value: file.expectedDiskSha256}]]}};
  const decision: Extract<ContextDecision, {phase: 'currentFile'}> = {phase: 'currentFile', request: {manuscriptId, files: [file]}};
  for (const request of [{manuscriptId: bufferRevision, files: [file]}, {manuscriptId, files: []}, {manuscriptId, files: [file, file]},
    {manuscriptId, files: [{...file, relativePath: 'other.tex'}]}, {manuscriptId, files: [{...file, expectedDiskSha256: 'b'.repeat(64)}]},
    {manuscriptId, files: [{...file, buffer: {revision: bufferRevision, text: 'Synthetic'}}]}, {manuscriptId, files: [{...file, selection: {startUtf16: 0n, endUtf16: 1n}}]}]) {
    assert.equal(matchesContext(input, {...decision, request}), false);
  }
  assert.equal(matchesContext({...input, rows: {rows: []}}, decision), false);
  assert.equal(matchesContext({...input, rows: {rows: [[]]}}, decision), false);
  assert.equal(matchesContext({...input, rows: {rows: [[{kind: 'integer', value: 1n}]]}}, decision), false);
  assert.equal(matchesContext({...input, rows: {rows: [[{kind: 'text', value: file.expectedDiskSha256}, {kind: 'text', value: 'extra'}]]}}, decision), false);
  // The original matcher examines the first row; the Core resource owner supplies firstRequired reads.
  assert.equal(matchesContext({...input, rows: {rows: [...input.rows.rows, [{kind: 'text', value: 'unused row'}]]}}, decision), true);
});

test('materialized sources bind exact UTF-16 selection, full-buffer digest and lossless byte counter', () => {
  const {input, decision} = material({buffer: {revision: bufferRevision, text: '文🧪稿'}, selection: {startUtf16: 1n, endUtf16: 3n}, usedBytes: 9007199254740993n});
  const original = structuredClone({input, decision});
  assert.equal(matchesContext(ContextInputSerde.decode(ContextInputSerde.encode(input)), ContextDecisionSerde.decode(ContextDecisionSerde.encode(decision))), true);
  assert.deepEqual({input, decision}, original);
  const encoded = Buffer.from(ContextDecisionSerde.encode(decision)).toString();
  const wrongCounter = encoded.replace(/"usedBytes":\d+/u, `"usedBytes":${Number(decision.usedBytes)}.0`); assert.notEqual(wrongCounter, encoded);
  // Public Serde refuses a floating-point counter; it is never rounded into a valid usize.
  assert.throws(() => ContextDecisionSerde.decode(Buffer.from(wrongCounter)));
  assert.equal(matchesContext(input, {...decision, usedBytes: decision.usedBytes + 1n}), false);
});

test('materialized response cannot replace source identity, snapshot metadata or text bounds', () => {
  const {input, decision} = material({buffer: {revision: bufferRevision, text: '文🧪稿'}, selection: {startUtf16: 1n, endUtf16: 3n}});
  const anchor = {manuscriptId, diskSha256: input.diskHash, bufferRevision, startUtf16: 1n, endUtf16: 3n};
  const encode = (value: Parameters<typeof encodeCanonicalJsonValue>[0]): string => Buffer.from(encodeCanonicalJsonValue(value)).toString();
  for (const source of [{...decision.source, sourceId: 'writing:other'}, {...decision.source, resourceId: 'other.tex'}, {...decision.source, kind: 'note' as const},
    {...decision.source, revision: 'sha256:other'}, {...decision.source, text: decision.source.text.repeat(3)},
    ...[null, 'invalid', 'null', '[]', '{}', encode({...anchor, manuscriptId: bufferRevision}), encode({...anchor, diskSha256: 'other'}), encode({...anchor, bufferRevision: manuscriptId}),
      encode({...anchor, startUtf16: 0n}), encode({...anchor, endUtf16: 4n})].map(anchor => ({...decision.source, anchor}))]) {
    assert.equal(matchesContext(input, {...decision, source}), false);
  }
  assert.equal(matchesContext(input, {...decision, source: {...decision.source, anchor: encode({...anchor, extra: 'retained metadata'})}}), true);
});

test('byte accounting uses the larger full source and original checked u64 addition', () => {
  const full = '短', disk = '较长的磁盘内容 🧪', size = BigInt(Buffer.byteLength(disk)), max = 18446744073709551615n;
  const {input, decision} = material({disk, buffer: {revision: bufferRevision, text: full}, usedBytes: max - size});
  assert.equal(decision.usedBytes, max); assert.equal(matchesContext(input, decision), true);
  assert.equal(matchesContext({...input, usedBytes: input.usedBytes + 1n}, {...decision, usedBytes: max + 1n}), false);
  const incorrect = input.usedBytes + BigInt(full.length); assert.notEqual(incorrect, decision.usedBytes);
  assert.equal(matchesContext(input, {...decision, usedBytes: incorrect}), false);
});

test('checkpoint plans retain original CAS, safe revision ceiling and exact replay equality', () => {
  const checkpoint: CheckpointRecord['checkpoint'] = {schemaVersion: 1, manuscriptId, relativePath: 'main.tex', version: 2n, content: 'Synthetic', reviewBaseline: 'Synthetic',
    savedSha256: hash('Synthetic'), savedVersion: 1n, operations: [], saveIntent: null, editorReceipt: null};
  const current: CheckpointRecord = {revision: 9007199254740990n, checkpoint}, write: CheckpointWrite = {expectedRevision: current.revision, checkpoint};
  const plan: CheckpointPlan = {write, record: {revision: current.revision + 1n, checkpoint}, writeRequired: true};
  assert.equal(planMatches(write, current, plan), true);
  const high = {...current, revision: current.revision + 1n}, next = {...write, expectedRevision: high.revision};
  assert.equal(planMatches(next, high, {write: next, record: {revision: high.revision + 1n, checkpoint}, writeRequired: true}), false);
  const replay = {write: next, record: {...high, revision: high.revision + 1n}, writeRequired: false};
  assert.equal(planMatches(next, replay.record, replay), true);
  assert.equal(planMatches(next, {...replay.record, checkpoint: {...checkpoint, content: 'changed'}}, replay), false);
});
