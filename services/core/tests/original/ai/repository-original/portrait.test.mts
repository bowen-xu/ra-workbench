import {originalSql, Authorization, type AuthContext} from "../../sqlite-hooks.mts";
/** Both original portrait_conversations/tests.rs lookup/atomic-publication cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {sqlInteger} from '../../sqlite-values.mts';

import {getRun} from '../../../../src/ai/run-repository.mts';
import {database, TestDirectory, insertSelectionSource, selectionDraft, preview, insertRun, expectAiError, scalar, clearAuthorizer} from './fixture.mts';
test('shared_turn_lookup_distinguishes_missing_from_database_failure', async () => {
  const db = await database(); await using directory = await TestDirectory.new(); try {
    await insertSelectionSource(db); const draft = selectionDraft('anchor-ai'); draft.confirmedScopeHash = (await preview(db, directory.credentials(), draft)).scopeHash;
    const run = await insertRun(db, directory.credentials(), draft); assert.equal((await getRun(db, run.id)).sharedTurnId, null);
    let denied = false; originalSql(db).authorizer((context: AuthContext) => {if (context.action.kind === 'Read' && context.action.tableName === 'agent_submissions') {denied = true; return Authorization.Deny;} return Authorization.Allow;});
    const result = getRun(db, run.id); await expectAiError(result, 'Database'); clearAuthorizer(db); assert.equal(denied, true);
    await db.run("insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,?2,'invalid-uuid',?3,1,'{}')", [run.sharedConversationId, run.sharedRequestId, randomUUID()]);
    await expectAiError(getRun(db, run.id), 'Database');
  } finally {await db.close();}
});
test('shared_turn_lookup_failure_before_commit_does_not_publish_run', async () => {
  const db = await database(); await using directory = await TestDirectory.new(); try {
    await insertSelectionSource(db); const draft = selectionDraft('anchor-ai'); draft.confirmedScopeHash = (await preview(db, directory.credentials(), draft)).scopeHash;
    let denied = false; originalSql(db).authorizer((context: AuthContext) => {if (context.action.kind === 'Read' && context.action.tableName === 'agent_submissions') {denied = true; return Authorization.Deny;} return Authorization.Allow;});
    await expectAiError(insertRun(db, directory.credentials(), draft), 'Database'); clearAuthorizer(db); assert.equal(denied, true);
    for (const table of ['ai_runs', 'ai_scope_items', 'agent_conversations', 'agent_legacy_ai_run_bindings']) assert.equal(sqlInteger(await scalar(db, `select count(*) from ${table}`)), 0n, `${table} must not be published`);
  } finally {await db.close();}
});
