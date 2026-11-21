import assert from 'node:assert/strict';
import {mkdtemp, rm, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {Account} from '@research-assistant/data-runtime';
import {sqliteLibraryResource} from '../../src/app/sqlite-library-resource.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';

test('worker SQL owner reconciles the database main file with the shared extent account', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-sqlite-extent-'));
  const filename = path.join(root, 'database.sqlite');
  const account = await Account.inventoryFiles([filename, filename + '-wal', filename + '-shm'], 1024n * 1024n, 128n * 1024n);
  const database = await WorkerConnection.open(filename, {libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY), extentAccount: account});
  try {
    await database.exec('create table extent_probe(value text);');
    await database.run('insert into extent_probe values(?1)', 'physical extent');
    const mainFile = BigInt((await stat(filename)).size);
    assert.ok(mainFile > 0n);
    assert.ok(account.usage().managedFileExtentBytes >= mainFile);
  } finally {await database.close(); await rm(root, {recursive: true, force: true});}
});
