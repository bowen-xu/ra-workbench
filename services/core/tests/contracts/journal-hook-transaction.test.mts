import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {AgentEvent, type ItemKind} from '@research-assistant/agent-core/protocol';
import {JournalCommand} from '../../src/data-interface/journal/command.mts';
import {JournalError} from '../../src/agent/repository/journal.mts';
import {validateHookPrompts} from '../../src/data-interface/journal/hook-prompts.mts';

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
async function database(t: TestContext) {
  const db = await sqlite3.open(':memory:'); db.configure('integerMode', 'mixed');
  t.after(async () => {if (db.open) await db.close();}); return db;
}
function command(hook: boolean) {
  const kind: ItemKind = hook ? {type: 'hookPrompt', invocationId: id(5), fragments: [{runId: id(6), inputText: '<hook_prompt>synthetic</hook_prompt>'}]} : {type: 'assistantMessage'};
  const events = [AgentEvent.new(id(1), 1n, 0n, id(2), {type: 'itemAccepted', turnId: id(3), itemId: id(4), kind, text: '', phase: null, source: null})];
  return JournalCommand.new(id(1), id(2), 0n, events, null, 0n);
}
const expected = (cause: unknown) => cause instanceof JournalError && cause.code === (process.platform === 'darwin' ? 'Corrupt' : 'InvalidInput');

test('a journal command without hooks leaves the real caller transaction untouched', async t => {
  const db = await database(t); await db.exec('BEGIN');
  try {await validateHookPrompts(db, command(false), []); assert.equal(db.inTransaction, true);}
  finally {await db.exec('ROLLBACK');}
});

test('hook validation restores autocommit after the original snapshot read fails', async t => {
  const db = await database(t); assert.equal(db.inTransaction, false);
  await assert.rejects(validateHookPrompts(db, command(true), []), expected);
  assert.equal(db.inTransaction, false); await db.exec('create table still_usable(value integer)');
});

test('hook validation keeps an existing transaction owned by its caller after a failed read', async t => {
  const db = await database(t); await db.exec('BEGIN');
  try {await assert.rejects(validateHookPrompts(db, command(true), []), expected); assert.equal(db.inTransaction, true);}
  finally {await db.exec('ROLLBACK');}
});
