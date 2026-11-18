import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parse, stringify, v4, v5, v7, version} from '../../src/runtime/uuid.mts';

test('historical simple/braced/URN IDs retain arbitrary version and variant bits', () => {
  const canonical = 'a987fbc9-4bed-0789-0abc-4fbed1a1f1f1';
  for (const value of [canonical.toUpperCase(), canonical.replaceAll('-', ''),
    '{' + canonical + '}', 'urn:uuid:' + canonical.toUpperCase()]) {
    assert.equal(stringify(parse(value)), canonical);
    assert.equal(version(value), 0);
  }
  for (const value of ['00000000-0000-0000-0000-000000000000', 'ffffffff-ffff-ffff-ffff-ffffffffffff']) {
    assert.equal(stringify(parse(value)), value);
  }
  assert.equal(version('a987fbc9-4bed-f789-0abc-4fbed1a1f1f1'), 15);
});

test('the single SDK producer rejects invalid prefixes, lengths, characters and wrapped simple IDs', () => {
  const canonical = 'a987fbc9-4bed-0789-0abc-4fbed1a1f1f1';
  for (const value of ['URN:UUID:' + canonical, 'urn:UUID:' + canonical, canonical + '\n',
    canonical + '\0', '{' + canonical.replaceAll('-', '') + '}', canonical.replace('a', 'g')]) {
    assert.throws(() => parse(value));
    assert.throws(() => version(value));
  }
  for (const value of [new Uint8Array(15), new Uint8Array(17), [...new Uint8Array(15), 256],
    [...new Uint8Array(15), -1], [...new Uint8Array(15), 0.5]]) {
    assert.throws(() => stringify(value), /sixteen bytes/u);
  }
});

test('public v5 generation preserves RFC vectors and the original namespace byte order', () => {
  const dns = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
  assert.equal(v5('www.widgets.com', dns), '21f7f8de-8051-5b89-8680-0195ef798b6a');
  assert.equal(v5('www.widgets.com', parse(dns)), '21f7f8de-8051-5b89-8680-0195ef798b6a');
  const originalNamespace = 'a987fbc9-4bed-0789-0abc-4fbed1a1f1f1';
  const expected = v5('原始命名空间', parse(originalNamespace));
  assert.equal(v5('原始命名空间', '{' + originalNamespace.toUpperCase() + '}'), expected);
  assert.equal(version(expected), 5);
});

test('generation uses mature random/time UUID producers and keeps one-isolate v7 ordering', () => {
  assert.equal(version(v4()), 4);
  let previous = v7();
  for (let index = 0; index < 1000; index++) {
    const next = v7(); assert.equal(version(next), 7); assert.ok(next > previous); previous = next;
  }
});
