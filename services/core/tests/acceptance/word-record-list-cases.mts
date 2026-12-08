import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {encodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {LegacyWordListError} from './word-record-list-legacy.mts';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import {ATTACHMENT, HASH, database, type WordRuntime} from './word-record-list-fixture.mts';

export interface Comparison {readonly name: string; readonly equivalent: boolean; readonly old?: unknown; readonly next?: unknown; readonly scope?: string}
export async function reset(runtime: WordRuntime): Promise<void> {await database(runtime.store, db => db.exec('delete from word_explanations'));}
async function insert(runtime: WordRuntime, id: string, body: string, updated = '2026-12-08T00:00:00.000Z'): Promise<void> {
  await database(runtime.store, db => db.run('insert into word_explanations(id,attachment_id,content_sha256,payload_json,updated_at) values(?1,?2,?3,?4,?5)',
    [id, ATTACHMENT, HASH, body, updated]));
}
export async function retainForCold(runtime: WordRuntime): Promise<void> {
  await reset(runtime); await insert(runtime, 'cold', Buffer.from(encodeJsonValue(runtime.record('cold-retained'))).toString());
}
function digest(value: JsonValue): string {return createHash('sha256').update(encodeJsonValue(value)).digest('hex');}
async function failure(use: () => Promise<unknown>): Promise<JsonValue> {
  try {await use(); assert.fail('expected failure, never publish a partial list');}
  catch (cause) {
    if (cause instanceof LegacyWordListError || cause instanceof PluginDataError) return cause.toJSON();
    if (cause !== null && typeof cause === 'object' && 'code' in cause && 'message' in cause
      && typeof cause.code === 'string' && typeof cause.message === 'string') return {code: cause.code, message: cause.message};
    throw cause;
  }
}
async function compareFailure(runtime: WordRuntime, name: string): Promise<Comparison> {
  const old = await failure(runtime.old), next = await failure(runtime.next);
  // Record concrete diagnostics before any summary assertion. New transport
  // errors must not be silently relabelled as legacy errors for this oracle.
  assert.ok(isJsonObject(old) && isJsonObject(next));
  const equivalent = old.code === next.code && old.message === next.message;
  return {name, equivalent, old, next};
}

export async function verifyWordData(runtime: WordRuntime, large: boolean): Promise<Comparison[]> {
  const reports: Comparison[] = [];
  await reset(runtime); assert.deepEqual(await runtime.old(), []); assert.deepEqual(await runtime.next(), []);
  reports.push({name: 'empty', equivalent: true});
  const first = runtime.record('first'), middle = runtime.record('middle'), last = runtime.record('last'); assert.ok(isJsonObject(first));
  const exact = {...first, extra: {integer: 9007199254740993n, zero: -0, unicode: '\ufeff中\0😀', ['__proto__']: 'kept'}};
  await insert(runtime, 'z', Buffer.from(encodeJsonValue(last)).toString(), '2026-12-08T00:00:01Z');
  await insert(runtime, 'b', Buffer.from(encodeJsonValue(middle)).toString());
  await insert(runtime, 'a', Buffer.from(encodeJsonValue(exact)).toString());
  const old = await runtime.old(), next = await runtime.next(); assert.deepEqual(old, [exact, middle, last]); assert.deepEqual(next, old);
  reports.push({name: 'stable SQL updated_at/id order, unknown fields and exact values', equivalent: true, scope: digest(old)});
  await reset(runtime);
  const duplicate = Buffer.from(encodeJsonValue(first)).toString().replace('"word":"work"', '"word":null,"word":"work"');
  await insert(runtime, 'a', (large ? ' '.repeat(16 * 1024 * 1024 + 1) : ' ') + duplicate);
  assert.deepEqual(await runtime.next(), await runtime.old()); reports.push({name: large ? 'raw single row >16MiB, small canonical object' : 'duplicate-key exact JSON', equivalent: true});
  if (large) {
    await reset(runtime); const padding = 'x'.repeat(18_000);
    await database(runtime.store, async db => {
      await db.exec('begin immediate');
      try {
        for (let index = 0; index < 1000; index++) {
          const id = String(index).padStart(4, '0');
          await db.run('insert into word_explanations(id,attachment_id,content_sha256,payload_json,updated_at) values(?1,?2,?3,?4,?5)',
            [id, ATTACHMENT, HASH, Buffer.from(encodeJsonValue({...first, id, padding})).toString(), '2026-12-08T00:00:00Z']);
        }
        await db.exec('commit');
      } catch (cause) {await db.exec('rollback'); throw cause;}
    });
    const expected = await runtime.old(), actual = await runtime.next(); assert.ok(encodeJsonValue(expected).length > 16 * 1024 * 1024);
    assert.deepEqual(actual, expected); reports.push({name: '1000 valid canonical records, whole result >16MiB', equivalent: true, scope: digest(expected)});
  }
  await reset(runtime); await insert(runtime, 'a', 'null'); reports.push(await compareFailure(runtime, 'valid JSON with invalid record structure'));
  await reset(runtime);
  // BLOB holds valid JSON so the unchanged json_valid CHECK remains active.
  await database(runtime.store, db => db.run('insert into word_explanations values(?1,?2,?3,?4,?5)',
    ['a', ATTACHMENT, HASH, Buffer.from(encodeJsonValue(first)), '2026-12-08T00:00:00Z']));
  assert.equal((await database(runtime.store, db => db.get('select typeof(payload_json) as kind from word_explanations')))?.kind, 'blob');
  reports.push(await compareFailure(runtime, 'historical BLOB column is not reinterpreted as TEXT'));
  await reset(runtime); return reports;
}

export async function verifyUtf8Priority(runtime: WordRuntime): Promise<Comparison> {
  await reset(runtime); await insert(runtime, 'a', 'null');
  // SQLite accepts this JSON string's syntax, while the original native TEXT
  // reader must still fail UTF-8 conversion. No CHECK bypass or schema edit.
  await database(runtime.store, db => db.run("insert into word_explanations values(?1,?2,?3,cast(X'7b2278223a2280227d' as text),?4)",
    ['z', ATTACHMENT, HASH, '2026-12-08T00:00:00Z']));
  const observation = await compareFailure(runtime, 'later invalid UTF8 wins over earlier invalid structure');
  await reset(runtime); return observation;
}

export async function verifyInputBeforeSql(runtime: WordRuntime): Promise<Comparison> {
  const held = await runtime.store.connection();
  const invalidAttachment = '汉'.repeat(43), invalidHash = 'a'.repeat(63);
  const operations = Promise.all([failure(() => runtime.old(invalidAttachment, HASH)), failure(() => runtime.old(ATTACHMENT, invalidHash))]);
  try {
    const observed = await Promise.race([operations, delay(500).then(() => null)]);
    assert.notEqual(observed, null, 'invalid preflight queued behind a held SQL guard');
    assert.deepEqual(observed, Array.from({length: 2}, () => ({code: 'invalid_input', message: '附件身份无效。'})));
    return {name: 'historical command rejects invalid input before SQL admission; Reader factory remains plugin-owned acceptance', equivalent: true};
  } finally {await held.close(); await operations;}
}
