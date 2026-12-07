import assert from 'node:assert/strict';
import {test} from 'node:test';
import {exactScenarioValue} from './plugin-data-scenario-exact.mts';

test('exact scenario tags preserve integers, negative zero and nesting', () => {
  assert.deepEqual(exactScenarioValue({values: [{$integer: '-9223372036854775808'}, {$integer: '18446744073709551615'}, {$real: '-0'}, 1.5]}),
    {values: [-9223372036854775808n, 18446744073709551615n, -0, 1.5]});
});
test('exact scenario rejects malformed, ambiguous and out-of-range tags and unsafe literals', () => {
  for (const value of [{$integer: ''}, {$integer: '-0'}, {$integer: '+1'}, {$integer: '01'}, {$integer: '18446744073709551616'},
    {$integer: '-9223372036854775809'}, {$integer: '9'.repeat(100)}, {$real: '0'}, {$integer: '1', extra: true}, {$integer: 1},
    9007199254740992, Infinity]) assert.throws(() => exactScenarioValue(value));
});
