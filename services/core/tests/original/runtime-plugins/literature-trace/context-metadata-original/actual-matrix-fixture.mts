import {isFixtureJson} from '../fixture-values.mts';
import {allArrays as readArrayRows} from '../../../../../src/storage/positional-sql.mts';
/** Original evidence_matrix.rs Core/real-package fixture, calls, counts and close. */
import assert from 'node:assert/strict';import type {TestContext} from 'node:test';import {isJsonObject} from '@research-assistant/agent-core/primitives';import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';import {actualPackage,Fixture,withDb,reopenActualFixture} from './actual-package-fixture.mts';import {seed} from './matrix-fixture.mts';
export {Fixture,withDb,reopenActualFixture};export {draft,cell,statement} from './matrix-fixture.mts';export {scalar,rowValues} from '../../../ai/repository-original/fixture.mts';export {normalizeUuid as parseUuid} from '@research-assistant/workbench-backend-sdk/serde';
export const requiresPackage=process.env.RESEARCH_ASSISTANT_RUN_ACTUAL_LITERATURE==='1'?{}:{skip:'requires the current independent literature package'};
export function must<T>(value:T|null|undefined):T{assert.ok(value!==null&&value!==undefined);return value;}
export function object(value:unknown):Record<string,JsonValue>{assert.ok(isFixtureJson(value));assert.ok(isJsonObject(value));return value;}
export function array(value:unknown):JsonValue[]{assert.ok(isFixtureJson(value));assert.ok(Array.isArray(value));return value;}
export function string(value:unknown):string{assert.ok(typeof value==='string');return value;}
export async function fixture(t:TestContext){const[catalog,key]=await actualPackage(),f=await Fixture.create(t);await seed(f);await f.bindActualPackage(catalog,key);return f;}
export function counts(f:Fixture){return withDb(f.store,async db=>{const statement=await db.prepare('select (select count(*) from evidence_matrices),(select count(*) from evidence_matrix_revisions),(select count(*) from evidence_matrix_cells),(select count(*) from evidence_matrix_cell_revisions)');try{return (await readArrayRows(statement, []))[0];}finally{await statement.finalize();}});}
export async function close(f:Fixture){await f.service.shutdown();await f.store.sharedAgentConnection().shutdown();}
