import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, rm, writeFile, symlink} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {UserInput, EvidenceImage} from '@research-assistant/agent-api';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import {content, contentAsync} from '@research-assistant/agent-core/user-input/evidence';
import {Directory, readBoundedFile} from '../../src/agent/instructions/directory.mts';
import {materializeImageManifest, read, submissionRepositoryError, SqliteSubmissionStore} from '../../src/agent/repository/submissions.mts';
import {fixture} from './context-prepare-replay-fixture.mts';
import {SqlRepositoryError} from '../../src/agent/repository/sql-error.mts';

const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const hash = createHash('sha256').update(bytes).digest('hex');
function image(): EvidenceImage {return {assetId: hash, captureId: randomUUID(), mediaType: 'image/png', byteSize: BigInt(bytes.length)};}
function input(first = image(), second = image()): UserInput[] {
  const annotation = (image: EvidenceImage): UserInput => ({type: 'annotation', source: 'source://note:#synthetic', title: '<Figure>', text: '</research_reference>&', comment: 'Inspect this target', image, displayText: null});
  return [{type: 'text', text: 'Explain', textElements: []}, annotation(first), annotation(second)];
}
async function temporary(t: TestContext) {
  const root = fileURLToPath(new URL('../../../../.tmp/submission-image-boundaries/', import.meta.url));
  await mkdir(root, {recursive: true}); const directory = await mkdtemp(path.join(root, 'case-'));
  t.after(() => rm(directory, {recursive: true, force: true})); return directory;
}

test('async physical image reads retain original evidence order, quoting and owned byte copies', async () => {
  const items = input(), calls: string[] = [], expected = content(items, () => bytes);
  const result = await contentAsync(items, async image => {calls.push(image.captureId); await Promise.resolve(); return bytes;});
  assert.deepEqual(result, expected);
  assert.deepEqual(calls, items.flatMap(item => item.type === 'annotation' && item.image !== null ? [item.image.captureId] : []));
  for (const part of result) if (part.kind === 'image') {assert.notEqual(part.bytes, bytes); assert.deepEqual(part.bytes, bytes);}
  const failure = Symbol('physical read failed'); let failedReads = 0;
  await assert.rejects(contentAsync(items, async () => {failedReads++; throw failure;}), cause => cause === failure);
  assert.equal(failedReads, 1);
  let corruptReads = 0;
  await assert.rejects(contentAsync(items, async () => {corruptReads++; return new Uint8Array(bytes.length);}), cause => cause instanceof SubmissionError && cause.code === 'Corrupt');
  assert.equal(corruptReads, 1);
});

test('bounded native file reads support exact BigInt limits and stop at EOF', async t => {
  const root = await temporary(t); await writeFile(path.join(root, 'bytes.bin'), bytes);
  await using directory = await Directory.root(root);
  for (const [limit, expected] of [[0n, new Uint8Array()], [5n, bytes.slice(0, 5)], [BigInt(bytes.length), bytes], [18446744073709551615n, bytes]] as const) {
    const file = await directory.configFile('bytes.bin'); assert.ok(file);
    try {assert.deepEqual(new Uint8Array(await readBoundedFile(file, limit)), expected);} finally {await file.close();}
  }
});

test('evidence lowering copies Node Buffer bytes before its caller can mutate them', async () => {
  const shared = Buffer.from(bytes), userInput = input(), result = await contentAsync(userInput, async () => shared);
  shared.fill(0);
  for (const part of result) if (part.kind === 'image') assert.deepEqual(part.bytes, bytes);
});

test('frozen image manifest reads the real object and rejects size, digest and symlink changes', async t => {
  const root = await temporary(t), filename = path.join(root, 'ai-reading-images', hash.slice(0, 2), hash.slice(2, 4), `${hash}.png`);
  await mkdir(path.dirname(filename), {recursive: true}); await writeFile(filename, bytes);
  const reference = {source_id: 'source', content_sha256: hash, media_type: 'image/png', byte_size: BigInt(bytes.length), ordinal: 0};
  const saved = await materializeImageManifest(root, [reference]); const image = saved[0]; assert.ok(image); assert.deepEqual(new Uint8Array(image.bytes), bytes);
  const corrupt = (cause: unknown) => cause instanceof SubmissionError && cause.code === 'Corrupt';
  await assert.rejects(materializeImageManifest(root, [{...reference, byte_size: reference.byte_size + 1n}]), corrupt);
  await writeFile(filename, new Uint8Array(bytes.length)); await assert.rejects(materializeImageManifest(root, [reference]), corrupt);
  await rm(filename); const outside = path.join(root, 'outside.png'); await writeFile(outside, bytes); await symlink(outside, filename);
  await assert.rejects(materializeImageManifest(root, [reference]), cause => cause instanceof SubmissionError && cause.code === 'Unavailable');
});

test('submission repository keeps original domain failures and classifies real SQL errors at its owner', async t => {
  const domain = new SubmissionError('Conflict'); assert.equal(submissionRepositoryError(SqlRepositoryError.domain(domain)), domain);
  const foreign = Symbol('foreign'); assert.throws(() => submissionRepositoryError(foreign), cause => cause === foreign);
  const db = await sqlite3.open(':memory:'); t.after(() => db.close());
  await assert.rejects(read(db, randomUUID(), randomUUID()), cause => cause instanceof SubmissionError && cause.code === 'Unavailable');
});

test('Core evidence adapter awaits actual stored image bytes before pure evidence lowering', async t => {
  const f = await fixture(t), relative = `objects/${hash.slice(0, 2)}/${hash}.png`;
  const filename = path.join(f.store.contentDirectory(), relative); await mkdir(path.dirname(filename), {recursive: true}); await writeFile(filename, bytes);
  const capture = image(), db = await f.store.connection();
  try {
    await db.raw.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?2,'image/png',?3,'synthetic')", hash, relative, capture.byteSize);
    await db.raw.run("insert into agent_evidence_images(id,content_sha256,media_type,byte_size,draft_held) values(?1,?2,'image/png',?3,1)", capture.captureId, hash, capture.byteSize);
  } finally {await db.close();}
  const userInput: UserInput[] = [{type: 'annotation', source: null, title: 'Synthetic image', text: 'quoted source', comment: 'user comment', image: capture, displayText: null}];
  const store = SqliteSubmissionStore.forApp(f.store), result = await store.evidenceContent(userInput), expected = content(userInput, () => bytes);
  assert.deepEqual(result, expected);
});
