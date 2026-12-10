import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {CatalogError, CatalogMutationError} from '@research-assistant/agent-core/conversation';
import {SqliteConversationCatalog} from '../../src/agent/repository/catalog.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {temporary, openDatabase, openManaged} from '../original/agent/command-tail-original/sql-fixture.mts';

test('managed catalog validation retains the original domain mutation layer before worker dispatch', async t => {
  const root = temporary(t), sql = await openDatabase(':memory:');
  await migrate(sql);
  const database = await openManaged(sql, join(root, 'log'));
  const catalog = new SqliteConversationCatalog(database);
  await catalog.workerRetention[Symbol.asyncDispose]();
  const nil = '00000000-0000-0000-0000-000000000000';
  const rename = {operation_id: randomUUID(), id: nil, expected_title: '新对话', title: 'title'};
  const creation = {operation_id: randomUUID(), id: nil, binding: {kind: 'sourceItem', resourceId: 'synthetic-source'}} as const;
  const archive = {operation_id: randomUUID(), id: nil, archived: true, expected_watermark: 0n};
  for (const call of [
      () => catalog.rename(rename),
      () => catalog.renameStatus(rename),
      () => catalog.createBound(creation),
      () => catalog.createBoundStatus(creation),
      () => catalog.setArchived(archive),
      () => catalog.archiveStatus(archive),
      () => catalog.validateArchive(archive),
  ]) {
    await assert.rejects(call, cause => {
        assert.ok(cause instanceof CatalogMutationError);
        assert.equal(cause.kind, 'domain');
        assert.ok(cause.failure instanceof CatalogError);
        assert.equal(cause.failure.code, 'InvalidInput');
        return true;
    });
  }
});
