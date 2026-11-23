import assert from 'node:assert/strict';
import sqlite3 from '@appthreat/sqlite3';
import {platform} from '../tests/original/data/benchmark-platform-node.mts';

const db = await sqlite3.open(':memory:');
try {
  const statements: bigint[] = [];
  assert.equal(platform.installStatementTrace(db, statement => {statements.push(statement); return 0;}), 0);
  await db.exec('create table benchmark_probe(value integer); insert into benchmark_probe values (1); update benchmark_probe set value=2;');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(statements.length > 0);
  const tracedSql = statements.map(statement => Buffer.from(platform.statementSql(statement) ?? []).toString());
  assert.ok(tracedSql.some(sql => sql.toLowerCase().includes('update benchmark_probe')), tracedSql.join(' | '));
  const cache = platform.cacheWriteStatus(db); assert.equal(cache.code, 0); assert.ok(cache.current >= 0);
  assert.equal(platform.getrusageSelf().code, 0);
  const processUsage = platform.procPidRusageV4(process.pid);
  if (process.platform === 'darwin') assert.equal(processUsage.code, 0); else assert.equal(processUsage.code, 1);
  console.info(JSON.stringify({status: 'passed', traceStatements: statements.length, cacheWrite: cache.current,
    rusage: platform.getrusageSelf().code, processRusage: processUsage.code}));
} finally {await db.close();}
