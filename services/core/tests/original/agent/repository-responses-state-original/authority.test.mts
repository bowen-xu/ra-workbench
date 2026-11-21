import {sqlInteger,sqlText} from '../model-contracts-original/fixture.mts';
import type {SqlRow} from '../../../../src/storage/connection.mts';
import {record} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original responses_state/tests/authority.rs complete deployed-checkpoint upgrade case.
import test from 'node:test';import assert from 'node:assert/strict';import {join} from 'node:path';
import {initializeThrough,connection,state,input,nextInput,receipt,fixed,migrate,temporary,ResponsesInputKind,type Connection} from './fixture.mts';
async function snapshot(db:Connection){const row=await db.get<SqlRow>('select schema_version,checkpoint_json,updated_at from agent_responses_checkpoints');return[sqlInteger(must(row).schema_version),must(row).checkpoint_json,must(row).updated_at]as const;}
test('authority_migration_preserves_old_checkpoint_and_replay',async t=>{const path=join(temporary(t),'authority-upgrade.sqlite'),scope=await initializeThrough(path,139),{db,owner}=await connection(path),store=state(owner,scope);await store.fixturePrepareInput(fixed(1),scope.model,input());await store.fixturePreserve(receipt(scope));const before=await snapshot(db);await migrate(db);assert.deepEqual(await snapshot(db),before);assert.equal(before[0],2n);await db.close();const reopened=state((await connection(path)).owner,scope),wire=await reopened.fixturePrepareWithAuthority(fixed(1),scope.model,nextInput(),ResponsesInputKind.Scoped(0n,false));assert.equal(wire.filter(item=>record(must(item)).type==='reasoning').length,1);assert.equal(record(wire.at(-1)).content,'continue');});
