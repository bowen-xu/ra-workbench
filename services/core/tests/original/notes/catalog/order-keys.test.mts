import {readFile} from 'node:fs/promises';
import {assert, test, jsonParse} from './helpers.mts';
import {jsonField} from '../../../../src/notes/sql-values.mts';
import {utcMillis} from '../../../../src/notes/catalog/order-keys.mts';
test('utc_milliseconds_match_browser_fixtures', async () => {
  const fixtures = jsonParse(await readFile(new URL('../../../../../../tests/contracts/note-catalog-time.json', import.meta.url), 'utf8')); assert.ok(Array.isArray(fixtures));
  for (const sample of fixtures) {const input = jsonField(sample, 'input'), milliseconds = jsonField(sample, 'milliseconds'); assert.equal(typeof input, 'string'); assert.equal(utcMillis(input as string), milliseconds, input as string);}
});
