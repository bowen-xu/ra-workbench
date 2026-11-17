import {mkdir, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import * as lance from '@lancedb/lancedb';
import {Field, FixedSizeList, Float32, Int64, Schema, Utf8} from 'apache-arrow';
import * as pty from 'node-pty';
import * as ort from 'onnxruntime-node';

async function verifyPty(): Promise<{readonly data: string; readonly exitCode: number}> {
  return new Promise((resolve, reject) => {
    const terminal = pty.spawn('/bin/sh', ['-c', 'printf "migration-pty\\n"; tty; stty size'],
      {name: 'xterm-256color', cols: 93, rows: 37, cwd: process.cwd(), env: process.env});
    let data = '';
    const timer = setTimeout(() => {terminal.kill(); reject(new Error('PTY_PROBE_TIMEOUT'));}, 5000);
    terminal.onData(chunk => {data += chunk;});
    terminal.onExit(event => {
      clearTimeout(timer);
      if (event.exitCode !== 0 || !data.includes('migration-pty') || !data.includes('37 93')) {
        reject(new Error(`PTY_PROBE_FAILED: ${event.exitCode}`));
      } else resolve({data, exitCode: event.exitCode});
    });
  });
}

async function verifyNative(directory: string): Promise<unknown> {
  await mkdir(directory, {recursive: true, mode: 0o700});
  const privateFile = path.join(directory, 'private-fixture.txt');
  await writeFile(privateFile, 'synthetic migration fixture', {mode: 0o600});
  const permissions = (await stat(privateFile)).mode & 0o777;
  if (permissions !== 0o600) throw new Error('PRIVATE_FILE_MODE_INVALID');
  const database = await sqlite3.open(path.join(directory, 'native.sqlite3'));
  database.configure('integerMode', 'mixed');
  database.function('migration_identity', {deterministic: true, innocuous: true, directOnly: false}, value => value);
  await database.exec('PRAGMA trusted_schema=OFF; CREATE VIEW v AS SELECT migration_identity(9007199254740993) AS value');
  const row = await database.get('SELECT value FROM v');
  if (row?.value !== 9007199254740993n) throw new Error('ELECTRON_SQLITE_INT64_INVALID');
  const sqliteVersion = await database.get('SELECT sqlite_version() AS version');
  await database.close();
  const vectors = await lance.connect(path.join(directory, 'vectors'));
  const schema = new Schema([new Field('id', new Utf8(), false), new Field('revision', new Int64(), false),
    new Field('vector', new FixedSizeList(3, new Field('item', new Float32(), false)), false)]);
  const table = await vectors.createTable('migration', [
    {id: 'first', revision: 9007199254740993n, vector: [1, 0, 0]},
    {id: 'second', revision: 2n, vector: [0, 1, 0]},
  ], {schema});
  const results = await table.vectorSearch([1, 0, 0]).distanceType('cosine').limit(2).toArray();
  if (results[0]?.id !== 'first' || results[0]?.revision !== 9007199254740993n) {
    throw new Error('ELECTRON_LANCEDB_ROUNDTRIP_INVALID');
  }
  table.close();
  vectors.close();
  const reopened = await lance.connect(path.join(directory, 'vectors'));
  const reopenedTable = await reopened.openTable('migration');
  const rows = await reopenedTable.countRows();
  reopenedTable.close();
  reopened.close();
  if (rows !== 2) throw new Error('ELECTRON_LANCEDB_REOPEN_INVALID');
  return {processId: process.pid, versions: process.versions, permissions,
    sqliteVersion, sqliteInt64Exact: true, lanceRowsAfterReopen: rows,
    lanceInt64Exact: true, onnxRuntimeVersion: ort.env.versions.node, pty: await verifyPty()};
}

const parent = process.parentPort;
if (!parent) throw new Error('NATIVE_PROBE_PARENT_MISSING');
parent.once('message', event => {
  const value: unknown = event.data;
  if (!value || typeof value !== 'object' || !('directory' in value) || typeof value.directory !== 'string') {
    throw new Error('NATIVE_PROBE_INPUT_INVALID');
  }
  void verifyNative(value.directory).then(result => {
    parent.postMessage({status: 'passed', result});
    process.exit(0);
  }).catch(error => {
    parent.postMessage({status: 'failed', message: error instanceof Error ? error.message : 'NATIVE_PROBE_FAILED'});
    process.exit(1);
  });
});
