import type {SqlRow} from '../../../../src/storage/connection.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original repository/git_workspaces/startup.rs one inline test.
import test from 'node:test';import assert from 'node:assert/strict';import {raw} from './fixture.mts';import {markMissingOnStartup} from '../../../../src/agent/repository/git-workspaces/startup.mts';
test('startup_marks_missing_without_deleting_inventory',async()=>{const db=await raw();await db.exec("create table agent_git_workspaces(id text primary key, worktree_path text, state text);\n            insert into agent_git_workspaces values ('missing','/path/that/does/not/exist','active');");assert.equal(await markMissingOnStartup(db),1n);assert.equal(must(must(must(must((await db.get<SqlRow>("select state from agent_git_workspaces where id='missing'")))))).state,'recovery_required');});
