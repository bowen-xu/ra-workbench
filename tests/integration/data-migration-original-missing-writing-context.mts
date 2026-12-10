// Direct port: storage_writing_context_tests.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {AppStore} from '../../services/core/src/storage/app-store.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
test('deliberately_missing_source_is_unavailable_without_domain_fallback',async()=>{
 const filename=await upgradeFilename(),sql=await sqlite3.open(':memory:'),store=await AppStore.forTest(sql,path.join(path.dirname(filename),'objects')),nil='00000000-0000-0000-0000-000000000000';(store as unknown as {ports:{workspaceContextSource:unknown}}).ports.workspaceContextSource=undefined;await store.sharedAgentConnection().withGuard(async guard=>{await assert.rejects(Promise.resolve().then(()=>store.materializeWorkspaceContextIn(guard.raw,{manuscriptId:nil,files:[]})),error=>error.kind==='Unavailable');await assert.rejects(Promise.resolve().then(()=>store.materializeCurrentWorkspaceFileIn(guard.raw,nil,'main.tex')),error=>error.kind==='Unavailable');});await sql.close();
});
