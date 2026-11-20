import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import * as application from '../../src/agent/note-application.mts';
import * as rejection from '../../src/agent/note-rejection.mts';
import * as undo from '../../src/agent/note-undo.mts';
import {Error as ReviewError} from '../../src/agent/note-review.mts';

const failure = (kind: ReviewError['kind']) => (cause: unknown) => cause instanceof ReviewError && cause.kind === kind;
for (const mode of ['number', 'bigint'] as const) test(`note receipts decode original SQLite columns in ${mode} integer mode`, async () => {
  const db = await sqlite3.open(':memory:');
  try {
    db.configure('integerMode', mode);
    await db.exec('create table agent_note_applications(application_id text, conversation_id text, page_id text, turn_id text, item_id text, proposal_id text, before_revision integer, applied_revision integer, before_hash text, after_hash text, created_at text); create table agent_note_rejections(decision_id text, conversation_id text, page_id text, turn_id text, item_id text, proposal_id text, created_at text); create table agent_note_undos(undo_id text, application_id text, before_revision integer, restored_revision integer, before_hash text, restored_hash text, created_at text);');
    const scope = {conversationId: randomUUID(), pageId: randomUUID(), turnId: randomUUID(), itemId: randomUUID()};
    assert.equal(await application.read(db, scope), null); assert.equal(await rejection.read(db, scope), null);
    const saved: application.Receipt = {schemaVersion: 1, applicationId: randomUUID(), ...scope, proposalId: 'note-rewrite:synthetic', beforeRevision: 16n, appliedRevision: 17n, beforeHash: 'a'.repeat(64), afterHash: 'b'.repeat(64), createdAt: 'synthetic-time'};
    await db.run('insert into agent_note_applications values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)', [saved.applicationId, saved.conversationId, saved.pageId, saved.turnId, saved.itemId, saved.proposalId, saved.beforeRevision, saved.appliedRevision, saved.beforeHash, saved.afterHash, saved.createdAt]);
    assert.deepEqual(await application.read(db, scope), saved);
    assert.equal(await undo.read(db, saved), null);
    const decisionId = randomUUID(), undoId = randomUUID();
    await db.run('insert into agent_note_rejections values(?1,?2,?3,?4,?5,?6,?7)', [decisionId, scope.conversationId, scope.pageId, scope.turnId, scope.itemId, saved.proposalId, saved.createdAt]);
    assert.deepEqual(await rejection.read(db, scope), {schemaVersion: 1, decisionId, ...scope, proposalId: saved.proposalId, createdAt: saved.createdAt});
    await db.run('insert into agent_note_undos values(?1,?2,17,18,?3,?4,?5)', [undoId, saved.applicationId, saved.afterHash, saved.beforeHash, saved.createdAt]);
    assert.deepEqual(await undo.read(db, saved), {schemaVersion: 1, undoId, applicationId: saved.applicationId, ...scope, proposalId: saved.proposalId, beforeRevision: 17n, restoredRevision: 18n, beforeHash: saved.afterHash, restoredHash: saved.beforeHash, createdAt: saved.createdAt});
    for (const read of [application.read, rejection.read]) await assert.rejects(read(db, {...scope, pageId: randomUUID()}), failure('Corrupt'));
    await db.exec("update agent_note_applications set before_revision='invalid'; update agent_note_rejections set decision_id=x'00'; update agent_note_undos set restored_revision='invalid';");
    await assert.rejects(application.read(db, scope), failure('Unavailable'));
    await assert.rejects(rejection.read(db, scope), failure('Unavailable'));
    await assert.rejects(undo.read(db, saved), failure('Unavailable'));
  } finally {await db.close();}
});

test('large stored receipt revisions retain exact i64 values', async () => {
  const db = await sqlite3.open(':memory:');
  try {
    db.configure('integerMode', 'bigint');
    await db.exec('create table agent_note_applications(application_id text, conversation_id text, page_id text, turn_id text, item_id text, proposal_id text, before_revision integer, applied_revision integer, before_hash text, after_hash text, created_at text);');
    const scope = {conversationId: randomUUID(), pageId: randomUUID(), turnId: randomUUID(), itemId: randomUUID()}, revision = 9007199254740993n;
    await db.run("insert into agent_note_applications values('application',?1,?2,?3,?4,'proposal',?5,?6,'before','after','time')", [scope.conversationId, scope.pageId, scope.turnId, scope.itemId, revision, revision + 1n]);
    const saved = await application.read(db, scope); assert.ok(saved);
    assert.equal(saved.beforeRevision, revision); assert.equal(saved.appliedRevision, revision + 1n);
  } finally {await db.close();}
});
