/** Legacy comparison: the host is synthetic; the Core service and SQLite are real. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Fixture} from './service-duplicate-review-original-fixture.mts';
import {failure} from '../native/package-original-fixture.mts';

test('legacy merge-history read reports the data error and preserves corrupt bytes across reopen', async t => {
  const f = await Fixture.new(t, 'history');
  try {
    await f.data.read(async db => {
      await db.exec("insert into merge_operations(id,survivor_item_id,merged_item_id,snapshot_json,state,created_at) values('m','survivor','source','{}','applied','2026')");
      await db.exec("update bibliographic_items set title=x'ff' where id='survivor'");
    });
    const error = await failure(() => f.service.reviewDuplicates(f.data.db, f.key, {kind: 'History'}));
    assert.equal(error.code, 'storage_error');
    assert.equal(error.dataError?.code, 'plugin_data_sql_failed');
    assert.equal(error.dataError?.resourceId, 'literature.duplicate-review.merge-history');
    assert.equal(error.dataError?.phase, 'read');
    assert.equal(error.dataError?.safeCause, 'invalid_column_type');
    const bytes = (data: typeof f.data) => data.read(async db => (await db.get<{bytes: string}>("select hex(title) as bytes from bibliographic_items where id='survivor'"))?.bytes);
    assert.equal(await bytes(f.data), 'FF');
    await f.service.shutdown();
    const reopened = await f.cold();
    assert.equal(await bytes(reopened), 'FF');
  } finally {await f.service.shutdown();}
});
