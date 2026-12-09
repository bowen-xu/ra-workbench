import assert from 'node:assert/strict';
import {test} from 'node:test';
import {integer, optionalInteger, unsignedInteger, text, optionalText} from '../../src/storage/sql-values.mts';
import {integer as aiInteger} from '../../src/ai/sql-values.mts';

test('SQLite numeric readers retain lossless ranges and reject text, absent and non-integral cells', () => {
  for (const value of [0, 5, -1, 9007199254740991, 0n, -9223372036854775808n, 9223372036854775807n]) assert.equal(integer(value), BigInt(value));
  assert.equal(integer(9007199254740993n), 9007199254740993n);
  assert.equal(unsignedInteger(9223372036854775807n), 9223372036854775807n);
  assert.equal(optionalInteger(null), null); assert.equal(optionalText(null), null);
  assert.equal(text('原始\0内容'), '原始\0内容');
  for (const value of ['1', null, undefined, true, {}, [], 1.5, -0, NaN, Infinity, 9007199254740992, 9223372036854775808n]) {
    assert.throws(() => integer(value)); assert.throws(() => aiInteger({value}, 'value'));
  }
  for (const value of [-1, -1n, 9223372036854775808n]) assert.throws(() => unsignedInteger(value));
  for (const value of [undefined, 1, 1n, Buffer.from('text')]) assert.throws(() => text(value));
});
